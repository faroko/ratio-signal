// Druhá stratégia "Trendový kanál + RSI" pre S&P 500 ÷ zlato.
// Používa ju robot (scripts/update.mjs) aj aplikácia (index.html), aby počítali rovnako.
//
// Postup:
// 1. Mesačné ratio S&P 500 ÷ zlato od 1871 (seed/ratio_pre1975.json + history.json od 1975).
// 2. Každý január sa z mesiacov do konca predošlého roka spočíta dlhodobý trend:
//    priamka cez logaritmus ratio (metóda najmenších štvorcov). Budúcnosť sa nepoužije.
// 3. Hladina M = hodnota trendu v danom mesiaci. Ostatné hladiny sú v rovnakom pomere k M
//    ako pevné hladiny k 2,01: L2 −28,9 %, L1 −15,9 %, H1 +18,9 %, H2 +26,4 %.
// 4. RSI(15) z mesačného ratio (Wilderovo vyhladenie). Presun hore (H1/H2) platí iba pri RSI < 65,
//    presun dole (L1/L2) iba pri RSI > 35. Ak RSI nepustí, čaká sa, kým sa RSI vráti.
export const KANAL = { fix: { L2: 1.43, L1: 1.69, M: 2.01, H1: 2.39, H2: 2.54 }, rsiN: 15, rsiHi: 65, rsiLo: 35 };
export const OFF = Object.fromEntries(Object.entries(KANAL.fix).map(([k, v]) => [k, v / KANAL.fix.M]));

const mIdx = m => (+m.slice(0, 4) - 1871) * 12 + (+m.slice(5, 7) - 1); // mesiace od 1871-01

// pre = {start:'1871-03', r:[...]}, rows = history.rows ([month, dow, spx, gold, eurusd]).
// Výsledok: [{m:'YYYY-MM', i, r}] zoradené podľa mesiaca.
export function monthlySeries(pre, rows) {
  const out = [];
  const s = mIdx(pre.start);
  pre.r.forEach((r, j) => { const i = s + j; out.push({ m: `${1871 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`, i, r }); });
  const lastPre = out.length ? out[out.length - 1].i : -1;
  for (const row of rows || []) {
    const i = mIdx(row[0]);
    if (i > lastPre && row[2] > 0 && row[3] > 0) out.push({ m: row[0], i, r: row[2] / row[3] });
  }
  return out;
}

// Trend pre každý rok: { year: {a, b} } kde log(ratio) ≈ a + b · (mesiac/12), fit z dát do konca predošlého roka.
export function trendByYear(series, fromYear = 1975) {
  const res = {};
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, k = 0;
  const lastYear = +series[series.length - 1].m.slice(0, 4);
  for (let y = fromYear; y <= lastYear; y++) {
    const lim = (y - 1871) * 12; // prvý mesiac roka y
    while (k < series.length && series[k].i < lim) {
      const x = series[k].i / 12, v = Math.log(series[k].r);
      n++; sx += x; sy += v; sxx += x * x; sxy += x * v; k++;
    }
    const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a = (sy - b * sx) / n;
    res[y] = { a, b };
  }
  return res;
}

export function levelsFor(tr, m) {
  const t = tr[+m.slice(0, 4)]; if (!t) return null;
  const M = Math.exp(t.a + t.b * mIdx(m) / 12);
  return Object.fromEntries(Object.entries(OFF).map(([k, v]) => [k, M * v]));
}

// Wilderovo RSI (rovnaké ako pandas ewm(alpha=1/n, adjust=False)).
export function rsi(vals, n = KANAL.rsiN) {
  const out = [null]; let au = null, ad = null;
  for (let i = 1; i < vals.length; i++) {
    const d = vals[i] - vals[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (au == null) { au = up; ad = dn; } else { au += (up - au) / n; ad += (dn - ad) / n; }
    out.push(ad === 0 ? 100 : 100 - 100 / (1 + au / ad));
  }
  return out;
}

// Všetko pre aktuálny mesiac: hladiny, RSI, povolenia presunu. curR = dnešné ratio (nahradí posledný mesiac).
export function kanalNow(pre, rows, curR) {
  const s = monthlySeries(pre, rows);
  if (curR > 0) s[s.length - 1] = { ...s[s.length - 1], r: curR };
  const last = s[s.length - 1], tr = trendByYear(s, +last.m.slice(0, 4));
  const R = rsi(s.map(x => x.r));
  const L = levelsFor(tr, last.m), v = R[R.length - 1];
  const t = tr[+last.m.slice(0, 4)];
  return { month: last.m, levels: L, rsi: v, rsiPrev: R[R.length - 2], okH: v < KANAL.rsiHi, okL: v > KANAL.rsiLo, slope: Math.exp(t.b) - 1 };
}

// Rozhodnutie podľa fázy cyklu. ph = { hf:{H1,H2}, lf:{L1,L2}, wait:{} } (hf = použité horné hladiny v cykle).
// hold = { stock, gold }: či ešte držíš akcie / zlato. H2 a L2 predávajú všetko, čo držíš, aj keď už v cykle boli
// (napr. ETF kúpené mesačnými vkladmi po H2 alebo mince nasporené po L2). H1/L1 platia raz za cyklus.
// Vráti { move: 'H1'|'H2'|'L1'|'L2'|null, waiting: hladina čakajúca na RSI alebo null }.
export function decide(ph, r, L, okH, okL, hold) {
  let move = null, waiting = null;
  const hs = hold ? hold.stock : !ph.hf.H2, hg = hold ? hold.gold : !ph.lf.L2;
  if (hs && r > L.H2) { if (okH) move = 'H2'; else waiting = 'H2'; }
  else if (!ph.hf.H1 && r > L.H1) { if (okH) move = 'H1'; else waiting = 'H1'; }
  if (!move && !waiting) {
    if (hg && r <= L.L2) { if (okL) move = 'L2'; else waiting = 'L2'; }
    else if (!ph.lf.L1 && r <= L.L1) { if (okL) move = 'L1'; else waiting = 'L1'; }
  }
  return { move, waiting };
}

export function applyMove(ph, move, when) {
  const p = { hf: { ...ph.hf }, lf: { ...ph.lf }, wait: {}, last: { level: move, date: when },
    hold: { stock: move !== 'H2', gold: move !== 'L2' } };
  if (move === 'H2') { p.hf = { H1: true, H2: true }; p.lf = { L1: false, L2: false }; }
  if (move === 'H1') { p.hf.H1 = true; p.lf = { L1: false, L2: false }; }
  if (move === 'L2') { p.lf = { L1: true, L2: true }; p.hf = { H1: false, H2: false }; }
  if (move === 'L1') { p.lf.L1 = true; p.hf = { H1: false, H2: false }; }
  return p;
}

// Východisková fáza podľa backtestu: posledný presun bol L2 v apríli 2026 (všetko v akciách).
export const START_PHASE = { hf: { H1: false, H2: false }, lf: { L1: true, L2: true }, wait: {}, last: { level: 'L2', date: '2026-04' }, hold: { stock: true, gold: false } };

// Robot nevidí tvoje obchody, preto si držbu odhaduje: mesačný vklad pri ratio ≤ M kupuje ETF, inak sporí na zlato.
export const holdOf = ph => ph.hold || { stock: !ph.hf.H2, gold: !ph.lf.L2 };

export const MOVE_TEXT = {
  H1: 'predaj 50 % akcií a kúp zlato', H2: 'predaj zvyšok akcií a kúp zlato',
  L1: 'predaj 50 % zlata a kúp akcie', L2: 'predaj zvyšok zlata a kúp akcie',
};
