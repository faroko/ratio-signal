// Ratio signál: stiahne aktuálne ceny, vypočíta ratio, pri prekročení hladiny pošle notifikáciu cez ntfy.
// Spúšťa ho GitHub Actions každých 30 minút. Vstup: datadir/ (posledný stav z vetvy "data"), výstup: out/.
import fs from 'node:fs';
import * as K from '../kanal.mjs';

const cfg = JSON.parse(fs.readFileSync('config.json', 'utf8'));
let DATA, OUT, now, SIG = [];
const UA = { 'User-Agent': 'Mozilla/5.0 (ratio-signal; github actions)' };

const readJson = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };
const fmt = (x, d = 2) => Number(x).toLocaleString('sk-SK', { minimumFractionDigits: d, maximumFractionDigits: d });

async function yahoo(sym) {
  for (const host of ['query1', 'query2']) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=5m`, { headers: UA });
      if (!r.ok) continue;
      const j = await r.json();
      const m = j?.chart?.result?.[0]?.meta;
      const p = m?.regularMarketPrice;
      if (p > 0) return { price: p, time: (m.regularMarketTime || 0) * 1000, src: `yahoo ${sym}` };
    } catch { /* skúsi ďalší */ }
  }
  return null;
}

// Denné zatváracie ceny z Yahoo za zadané obdobie: { 'YYYY-MM-DD': close }.
async function yahooDaily(sym, range = '2y') {
  for (const host of ['query1', 'query2']) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=1d`, { headers: UA });
      if (!r.ok) continue;
      const res = (await r.json())?.chart?.result?.[0];
      const ts = res?.timestamp || [], cl = res?.indicators?.quote?.[0]?.close || [];
      const out = {};
      ts.forEach((t, i) => { if (cl[i] > 0) out[new Date(t * 1000).toISOString().slice(0, 10)] = +cl[i].toFixed(4); });
      if (Object.keys(out).length) return out;
    } catch { /* skúsi ďalší */ }
  }
  return {};
}

export const DAILY_FIELDS = ['date', 'spx', 'dow', 'gold', 'eurusd', 'etf_spx', 'etf_dow'];

// Doplnenie dennej histórie spätne (2 roky), keď ešte neexistuje. Chýbajúce hodnoty sa doplnia predošlou.
async function backfillDaily() {
  const syms = [cfg.indices.spx.symbol, cfg.indices.dow.symbol, 'GC=F', 'EURUSD=X', cfg.indices.spx.etf.symbol, cfg.indices.dow.etf.symbol];
  const maps = await Promise.all(syms.map(s => yahooDaily(s, '2y')));
  return mergeDaily(maps);
}

export function mergeDaily(maps) {
  const dates = [...new Set(maps.slice(0, 3).flatMap(m => Object.keys(m)))].sort();
  const last = Array(maps.length).fill(null), rows = [];
  for (const d of dates) {
    const wd = new Date(d + 'T12:00:00Z').getUTCDay();
    if (wd === 0 || wd === 6) continue;
    maps.forEach((m, i) => { if (m[d] > 0) last[i] = m[d]; });
    if (last[0] && last[1] && last[2]) rows.push([d, ...last]);
  }
  return rows;
}

async function stooq(sym) {
  try {
    const key = process.env.STOOQ_APIKEY ? `&apikey=${process.env.STOOQ_APIKEY}` : '';
    const r = await fetch(`https://stooq.com/q/l/?s=${sym}&f=sd2t2c&h&e=csv${key}`, { headers: UA });
    if (!r.ok) return null;
    const line = (await r.text()).trim().split('\n')[1];
    if (!line) return null;
    const [, d, t, c] = line.split(',');
    const p = parseFloat(c);
    if (p > 0) return { price: p, time: Date.parse(`${d}T${t}Z`) || now.getTime(), src: `stooq ${sym}` };
  } catch { /* nič */ }
  return null;
}

// Zlaté ETC v EUR: najprv symbol z config.json; ak ho Yahoo nepozná, nájde ho podľa ISIN
// (search) a vezme prvý nemecký kurz v EUR (Xetra .DE, potom Frankfurt, Mníchov, Stuttgart...).
async function yahooEtc(e) {
  const direct = await yahoo(e.symbol);
  if (direct) return direct;
  if (!e.isin) return null;
  for (const host of ['query1', 'query2']) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v1/finance/search?q=${e.isin}&quotesCount=20&newsCount=0`, { headers: UA });
      if (!r.ok) continue;
      const syms = ((await r.json())?.quotes || []).map(x => x.symbol).filter(Boolean);
      const rank = s => { const i = ['.DE', '.F', '.MU', '.SG', '.DU', '.BE', '.HM'].findIndex(x => s.endsWith(x)); return i < 0 ? 99 : i; };
      for (const s of syms.filter(s => rank(s) < 99).sort((a, b) => rank(a) - rank(b))) {
        const q = await yahoo(s);
        if (q) return q;
      }
      return null;
    } catch { /* skúsi ďalší */ }
  }
  return null;
}

async function getQuotes() {
  const etcs = cfg.goldEtcs || [{ id: 'xg', symbol: '4GLD.DE' }];
  const [spx, dow, eur, sxr8, sxru, ...etcQ] = await Promise.all([
    yahoo(cfg.indices.spx.symbol), yahoo(cfg.indices.dow.symbol), yahoo('EURUSD=X'),
    yahoo(cfg.indices.spx.etf.symbol), yahoo(cfg.indices.dow.etf.symbol),
    ...etcs.map(e => yahooEtc(e).catch(() => null)), // zlaté ETC v EUR (Xetra)
  ]);
  const etc = Object.fromEntries(etcs.map((e, i) => [e.id, etcQ[i] || null]));
  // Zlato: spotová cena zo Stooq, ak nie je dostupná, tak futures z Yahoo (býva o pár desatín % vyššie).
  const gold = (await stooq('xauusd')) || (await yahoo('GC=F'));
  return { spx, dow, gold, eur, xg: etc.xg || null, etc, etf: { spx: sxr8, dow: sxru } };
}

async function notify(title, message, tags = ['chart_with_upwards_trend'], priority = 4) {
  // Každý signál sa uloží aj do signals.json (posledných 100), aplikácia ho zobrazí na Prehľade.
  SIG.unshift({ t: now.toISOString(), title, message, tag: tags[0] });
  SIG.length = Math.min(SIG.length, 100);
  const topic = process.env.NTFY_TOPIC;
  if (!topic) { console.log('[ntfy vypnuté]', title, '|', message); return; }
  const r = await fetch('https://ntfy.sh/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic, title, message, tags, priority, click: cfg.appUrl }),
  });
  console.log('ntfy', r.status, title);
}

// Udalosti prekročenia hladín medzi predošlou a aktuálnou hodnotou ratio.
// Signál bez odporúčania: ktorá hladina bola prekročená smerom von (H nahor, L nadol). Čo robiť, povie aplikácia podľa držby.
export function crossings(prev, cur, L) {
  const ev = [];
  if (!(prev > 0) || !(cur > 0)) return ev;
  if (prev <= L.H2 && cur > L.H2) ev.push({ level: 'H2', text: `nad H2 (${fmt(L.H2)})` });
  else if (prev <= L.H1 && cur > L.H1) ev.push({ level: 'H1', text: `nad H1 (${fmt(L.H1)})` });
  if (prev > L.L2 && cur <= L.L2) ev.push({ level: 'L2', text: `na alebo pod L2 (${fmt(L.L2)})` });
  else if (prev > L.L1 && cur <= L.L1) ev.push({ level: 'L1', text: `na alebo pod L1 (${fmt(L.L1)})` });
  return ev;
}

// Kde je ratio voči hladinám, napr. "medzi H1 2,63 a H2 2,79".
export function zone(r, L) {
  const f = n => `${n} ${fmt(L[n])}`;
  if (r > L.H2) return `nad ${f('H2')}`;
  if (r > L.H1) return `medzi ${f('H1')} a ${f('H2')}`;
  if (r > L.M) return `medzi ${f('M')} a ${f('H1')}`;
  if (r > L.L1) return `medzi ${f('L1')} a ${f('M')}`;
  if (r > L.L2) return `medzi ${f('L2')} a ${f('L1')}`;
  return `na alebo pod ${f('L2')}`;
}

export async function main() {
  DATA = process.env.DATA_DIR || 'datadir';
  OUT = process.env.OUT_DIR || 'out';
  now = new Date(process.env.NOW || Date.now());
  fs.mkdirSync(OUT, { recursive: true });
  const state = readJson(`${DATA}/state.json`, { last: {}, notified: {}, monthMsg: null, fail: 0 });
  const history = readJson(`${DATA}/history.json`, null) || readJson('seed/history.json', { rows: [] });
  const recent = readJson(`${DATA}/recent.json`, []);
  const prevLatest = readJson(`${DATA}/latest.json`, null);
  SIG = readJson(`${DATA}/signals.json`, []);

  const q = await getQuotes();
  const ok = q.spx && q.dow && q.gold;
  if (!ok) {
    state.fail = (state.fail || 0) + 1;
    console.log('Chýbajú ceny:', JSON.stringify(q));
    if (state.fail === 12) await notify('Ratio signál: chyba dát', 'Už 6 hodín sa nedarí stiahnuť ceny. Skontroluj GitHub Actions.', ['warning'], 3);
    if (prevLatest) fs.writeFileSync(`${OUT}/latest.json`, JSON.stringify({ ...prevLatest, stale: true, checked: now.toISOString() }));
    if (fs.existsSync(`${DATA}/daily.json`)) fs.copyFileSync(`${DATA}/daily.json`, `${OUT}/daily.json`); // vetva data sa prepisuje celá
  } else {
    state.fail = 0;
    const ratios = { spx: q.spx.price / q.gold.price, dow: q.dow.price / q.gold.price };
    const latest = {
      updated: now.toISOString(),
      quotes: { spx: q.spx, dow: q.dow, gold: q.gold, eurusd: q.eur, etf: q.etf, xg: q.xg, etc: q.etc },
      ratios,
    };
    fs.writeFileSync(`${OUT}/latest.json`, JSON.stringify(latest));

    // Prekročenia hladín.
    for (const k of ['spx', 'dow']) {
      const L = cfg.indices[k].levels;
      for (const e of crossings(state.last?.[k], ratios[k], L)) {
        const key = `${k}-${e.level}`;
        const lastT = state.notified?.[key] || 0;
        if (now.getTime() - lastT < 72 * 3600e3) continue; // ochrana proti opakovaniu pri kmitaní okolo hladiny
        state.notified = { ...state.notified, [key]: now.getTime() };
        await notify(`Pôvodná: ${cfg.indices[k].name}/zlato ${e.level}`, `Ratio ${fmt(ratios[k])} je ${e.text}.`, ['rotating_light'], 5);
      }
    }
    state.last = ratios;

    // Krátka história pre graf posledných dní (max. 45 dní).
    recent.push([now.getTime(), +q.spx.price.toFixed(2), +q.dow.price.toFixed(2), +q.gold.price.toFixed(2)]);
    while (recent.length && recent[0][0] < now.getTime() - 45 * 86400e3) recent.shift();

    // Aktuálny mesiac v mesačnej histórii.
    const month = now.toISOString().slice(0, 7);
    const row = [month, +q.dow.price.toFixed(2), +q.spx.price.toFixed(2), +q.gold.price.toFixed(2), q.eur ? +q.eur.price.toFixed(4) : null];
    const rows = history.rows || [];
    if (rows.length && rows[rows.length - 1][0] === month) rows[rows.length - 1] = row; else rows.push(row);
    history.rows = rows;

    // Druhá stratégia: trendový kanál + RSI (iba S&P 500). Len signály, bez odporúčania:
    // 1) ratio prekročí hladinu kanála smerom von (s hodnotou RSI),
    // 2) otočenie RSI: bolo 65+ pri ratio nad H1 a potom kleslo pod 65, kým je ratio stále nad H1 (dole zrkadlovo, kanal.mjs rsiTurn).
    if (cfg.kanal?.enabled !== false) {
      try {
        const kn = K.kanalNow(readJson('seed/ratio_pre1975.json', null), rows, ratios.spx);
        const L = kn.levels, r = ratios.spx, tag = 'Kanál + RSI', rsiT = `RSI(15) ${fmt(kn.rsi, 1)}`;
        const guard = key => { const t = state.kanalNotified?.[key] || 0; if (now.getTime() - t < 72 * 3600e3) return false; state.kanalNotified = { ...state.kanalNotified, [key]: now.getTime() }; return true; };
        const t = K.rsiTurn(state.kanalTurn, r, L, kn.rsi, now.toISOString().slice(0, 10));
        // Aktivácia hladiny: ratio nad H1 a RSI 65+ (v ľubovoľnom poradí), dole ratio na/pod L1 a RSI 35 a menej.
        if (t.newArmH && guard('arm-H')) await notify(`${tag}: aktivovaná hladina H`, `S&P 500/zlato ${fmt(r)} ${zone(r, L)} (kanál) a ${rsiT} je 65 alebo viac. Spustí sa, keď RSI klesne pod 65 a ratio bude stále nad H1.`, ['bell'], 4);
        if (t.newArmL && guard('arm-L')) await notify(`${tag}: aktivovaná hladina L`, `S&P 500/zlato ${fmt(r)} ${zone(r, L)} (kanál) a ${rsiT} je 35 alebo menej. Spustí sa, keď RSI stúpne nad 35 a ratio bude stále na/pod L1.`, ['bell'], 4);
        // Prekročenie hladiny bez aktivácie (RSI mimo pásma): len informácia s hodnotou RSI.
        for (const e of crossings(state.kanalLast?.r, r, L)) {
          if ((e.level[0] === 'H' && t.newArmH) || (e.level[0] === 'L' && t.newArmL)) continue;
          if (guard('lv-' + e.level)) await notify(`${tag}: ${e.level}`, `S&P 500/zlato ${fmt(r)} je ${e.text.replace(/(H|L)(\d)/, '$1$2 kanála')}. ${rsiT} (${kn.rsi < K.KANAL.rsiLo ? 'pod 35' : kn.rsi < K.KANAL.rsiHi ? 'medzi 35 a 65' : 'nad 65'}).`, ['rotating_light'], 5);
        }
        if (t.newH) await notify(`${tag}: spustená hladina ${t.fireH.level}`, `Aktivovaná hladina H sa spustila: ${rsiT} kleslo pod 65 a S&P 500/zlato ${fmt(r)} je ${zone(r, L)} (kanál). Platí hladina ${t.fireH.level}.`, ['rotating_light'], 5);
        if (t.newL) await notify(`${tag}: spustená hladina ${t.fireL.level}`, `Aktivovaná hladina L sa spustila: ${rsiT} stúplo nad 35 a S&P 500/zlato ${fmt(r)} je ${zone(r, L)} (kanál). Platí hladina ${t.fireL.level}.`, ['rotating_light'], 5);
        // Kontrola šírky kanála (raz za rok, len keď je kolísanie mimo bežného pásma).
        const yr = now.getUTCFullYear();
        if (!kn.sigmaOk && state.sigmaWarn !== yr) {
          state.sigmaWarn = yr;
          await notify(`${tag}: skontroluj šírku kanála`, `Kolísanie S&P 500/zlato okolo trendu je ${fmt(kn.sigma, 2)} (pri nastavení kanála 0,55, bežné pásmo 0,37 až 0,73). ${kn.sigma > K.KANAL.sigmaHi ? 'Ratio kolíše viac ako doteraz: hladiny môžu byť príliš úzke a presuny prichádzať priskoro.' : 'Ratio kolíše menej ako doteraz: hladiny môžu byť príliš široké a presuny prichádzať zriedka alebo vôbec.'} Odporúča sa prepočítať šírku hladín kanála. Podrobnosti v aplikácii, záložka Stratégia.`, ['warning'], 3);
        }
        const { newH, newL, newArmH, newArmL, ...tSave } = t;
        state.kanalTurn = tSave; delete state.kanalRsiMsg;
        state.kanalLast = { r, rsi: kn.rsi };
        delete state.kanal; delete state.kanalMonth;
        latest.kanal = { ...kn, turn: tSave };
        fs.writeFileSync(`${OUT}/latest.json`, JSON.stringify(latest));
      } catch (e) { console.log('Kanál + RSI: chyba výpočtu', e); }
    }

    // Denná história (graf 6 mesiacov / 2 roky a vývoj portfólia). Jeden riadok za pracovný deň, priebežne sa prepisuje.
    let daily = readJson(`${DATA}/daily.json`, null);
    if (!daily || !Array.isArray(daily.rows) || daily.rows.length < 100) {
      const rowsB = await backfillDaily();
      console.log('Denná história doplnená spätne:', rowsB.length, 'dní');
      daily = { fields: DAILY_FIELDS, note: 'Denné zatváracie ceny (Yahoo), dnešný riadok priebežne. Zlato spätne z futures GC=F.', rows: rowsB };
    }
    const wd = now.getUTCDay();
    if (wd >= 1 && wd <= 5) {
      const prev = daily.rows[daily.rows.length - 1] || [];
      const dRow = [now.toISOString().slice(0, 10), +q.spx.price.toFixed(2), +q.dow.price.toFixed(2), +q.gold.price.toFixed(2),
        q.eur ? +q.eur.price.toFixed(4) : prev[4] ?? null, q.etf.spx ? +q.etf.spx.price.toFixed(2) : prev[5] ?? null, q.etf.dow ? +q.etf.dow.price.toFixed(2) : prev[6] ?? null];
      if (prev[0] === dRow[0]) daily.rows[daily.rows.length - 1] = dRow; else daily.rows.push(dRow);
    }
    fs.writeFileSync(`${OUT}/daily.json`, JSON.stringify(daily));

    // Mesačná správa o vklade: prvý beh v novom mesiaci v pracovný deň po otvorení burzy v USA.
    const dow = now.getUTCDay();
    // Len v obchodný deň: posledná cena S&P musí byť z dnešného dňa (sviatok v USA, napr. 1. január, sa preskočí).
    const tradedToday = q.spx.time && new Date(q.spx.time).toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
    if (state.monthMsg !== month && dow >= 1 && dow <= 5 && now.getUTCHours() >= 15 && tradedToday) {
      state.monthMsg = month;
      const lines = ['spx', 'dow'].map(k => {
        const L = cfg.indices[k].levels, r = ratios[k];
        return `Pôvodná, ${cfg.indices[k].name}: ratio ${fmt(r)}, ${r <= L.M ? 'na alebo pod' : 'nad'} M ${fmt(L.M)}`;
      });
      if (latest.kanal) lines.push(`Kanál + RSI: ratio ${fmt(ratios.spx)}, ${ratios.spx <= latest.kanal.levels.M ? 'na alebo pod' : 'nad'} M ${fmt(latest.kanal.levels.M)}, RSI(15) ${fmt(latest.kanal.rsi, 1)}`);
      await notify('Mesačný vklad', lines.join('\n'), ['calendar'], 3);
      fs.writeFileSync(`${OUT}/.monthly`, month);
    }
  }

  fs.writeFileSync(`${OUT}/state.json`, JSON.stringify(state));
  fs.writeFileSync(`${OUT}/signals.json`, JSON.stringify(SIG));
  fs.writeFileSync(`${OUT}/history.json`, JSON.stringify(history));
  fs.writeFileSync(`${OUT}/recent.json`, JSON.stringify(recent));
}

if (process.argv[1] && process.argv[1].endsWith('update.mjs')) {
  main().catch(e => { console.error(e); process.exit(1); });
}
