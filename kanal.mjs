// Druhá stratégia "Trendový kanál + RSI" pre S&P 500 ÷ zlato.
// Používa ju robot (scripts/update.mjs) aj aplikácia (index.html), aby počítali rovnako.
//
// Postup:
// 1. Mesačné ratio S&P 500 ÷ zlato od 1871 (seed/ratio_pre1975.json + history.json od 1975).
// 2. Každý január sa z mesiacov do konca predošlého roka spočíta dlhodobý trend:
//    priamka cez logaritmus ratio (metóda najmenších štvorcov). Budúcnosť sa nepoužije.
// 3. Hladina M = hodnota trendu v danom mesiaci. Ostatné hladiny sú v rovnakom pomere k M
//    ako pevné hladiny k 2,01: L2 −28,9 %, L1 −15,9 %, H1 +18,9 %, H2 +26,4 %.
// 4. RSI(15) z mesačného ratio (Wilderovo vyhladenie). Signál je otočenie RSI (rsiTurn): nad H1 pri RSI 65+ sa hladina
//    aktivuje a presun príde, keď RSI klesne pod 65 a ratio je stále nad H1. Dole zrkadlovo (L1, RSI 35).
export const KANAL = { fix: { L2: 1.43, L1: 1.69, M: 2.01, H1: 2.39, H2: 2.54 }, rsiN: 15, rsiHi: 65, rsiLo: 35,
  // Kolísanie ratio okolo trendu (smerodajná odchýlka log). Šírka kanála je nastavená pri 0,55; mimo pásma ±1/3 treba šírku prepočítať.
  sigmaRef: 0.55, sigmaLo: 0.37, sigmaHi: 0.73 };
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

// σ = bežné kolísanie log(ratio) okolo trendu roka y, len z dát pred rokom y (bez znalosti budúcnosti).
export function sigmaFor(series, tr, y) {
  const t = tr[y]; if (!t) return null;
  const lim = (y - 1871) * 12; let n = 0, s1 = 0, s2 = 0;
  for (const x of series) { if (x.i >= lim) break; const e = Math.log(x.r) - (t.a + t.b * x.i / 12); n++; s1 += e; s2 += e * e; }
  return n > 1 ? Math.sqrt(s2 / n - (s1 / n) ** 2) : null;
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
// month (nepovinné, 'YYYY-MM'): pri ručnom zadaní, keď dáta skončili skôr; ratio sa pridá ako nový mesiac.
export function kanalNow(pre, rows, curR, month) {
  const s = monthlySeries(pre, rows);
  if (curR > 0 && month && month > s[s.length - 1].m) s.push({ m: month, i: mIdx(month), r: curR });
  else if (curR > 0) s[s.length - 1] = { ...s[s.length - 1], r: curR };
  const last = s[s.length - 1], tr = trendByYear(s, +last.m.slice(0, 4));
  const R = rsi(s.map(x => x.r));
  const L = levelsFor(tr, last.m), v = R[R.length - 1];
  const t = tr[+last.m.slice(0, 4)];
  const sigma = sigmaFor(s, tr, +last.m.slice(0, 4));
  return { month: last.m, dataMonth: (rows && rows.length ? rows[rows.length - 1][0] : null), levels: L, rsi: v, rsiPrev: R[R.length - 2], okH: v < KANAL.rsiHi, okL: v > KANAL.rsiLo, slope: Math.exp(t.b) - 1,
    sigma, sigmaOk: sigma == null || (sigma >= KANAL.sigmaLo && sigma <= KANAL.sigmaHi) };
}

// Rozhodnutie podľa fázy cyklu. ph = { hf:{H1,H2}, lf:{L1,L2}, wait:{} } (hf = použité horné hladiny v cykle).
// Otočenie RSI (pravidlo od 19. 12. 2026): hladina sa aktivuje, až keď je ratio nad H1 a RSI je zároveň 65 a viac.
// Signál (fire) vznikne, keď potom RSI klesne pod 65 a ratio je stále nad H1. Hladina signálu sa určí v tej chvíli:
// ratio nad H2 → H2, inak H1. Keď ratio klesne na H1 alebo pod, aktivácia aj signál sa zrušia. Dole zrkadlovo (L1, RSI 35).
export function rsiTurn(prev, r, L, rsi, when) {
  const t = { armH: false, armL: false, fireH: null, fireL: null, ...(prev || {}), newH: false, newL: false, newArmH: false, newArmL: false };
  const wasH = t.armH, wasL = t.armL;
  if (r > L.H1) {
    if (rsi >= KANAL.rsiHi) t.armH = true;
    else if (t.armH) { t.armH = false; t.fireH = { level: r > L.H2 ? 'H2' : 'H1', date: when, r, rsi }; t.newH = true; }
  } else { t.armH = false; t.fireH = null; }
  if (r <= L.L1) {
    if (rsi <= KANAL.rsiLo) t.armL = true;
    else if (t.armL) { t.armL = false; t.fireL = { level: r <= L.L2 ? 'L2' : 'L1', date: when, r, rsi }; t.newL = true; }
  } else { t.armL = false; t.fireL = null; }
  // Nová aktivácia (poradie nehrá rolu: RSI môže byť 65+ skôr, než ratio prekročí H1, alebo naopak).
  t.newArmH = t.armH && !wasH; t.newArmL = t.armL && !wasL;
  return t;
}

// Stav otočenia RSI z mesačných dát od 1975 (keď robot ešte nedodal živý stav).
export function rsiTurnMonthly(pre, rows, curR) {
  const s = monthlySeries(pre, rows);
  if (curR > 0) s[s.length - 1] = { ...s[s.length - 1], r: curR };
  const tr = trendByYear(s), R = rsi(s.map(x => x.r));
  let t = null;
  s.forEach((x, j) => { if (x.m >= '1975-01') t = rsiTurn(t, x.r, levelsFor(tr, x.m), R[j], x.m); });
  return t;
}

// Rozhodnutie podľa držby a otočenia RSI. hold = { stock, gold } (čo držíš v tejto stratégii), t = rsiTurn.
// H2/L2 predávajú všetko, čo držíš. Opakované H1/L1 v cykle predá len polovicu toho, čo pribudlo po predošlom H1/L1.
// Vráti { move, waiting }: waiting = ratio je za hladinou, ale RSI sa ešte neotočilo.
export function decide(ph, r, L, t, hold) {
  let move = null, waiting = null;
  // hold.cash = odložené peniaze na mince (patria k zlatu: L1 polovica, L2 všetko)
  const hs = hold ? hold.stock : !ph.hf.H2, hg = hold ? (hold.gold || !!hold.cash) : !ph.lf.L2;
  const fH = t?.fireH?.level, fL = t?.fireL?.level;
  // H1/L1 znova v tom istom cykle len pre to, čo pribudlo po poslednom H1/L1 (hold.newStock = ETF kúpené po H1, hold.newGold = mince kúpené po L1).
  const h1ok = !ph.hf.H1 || hold?.newStock > 0, l1ok = !ph.lf.L1 || hold?.newGold >= 2 || !!hold?.cash; // 1 minca sa nedelí, odložené € áno
  if (hs && fH === 'H2') move = 'H2';
  else if (hs && fH === 'H1' && h1ok) move = 'H1';
  else if (hs && r > L.H2) waiting = 'H2';
  else if (hs && r > L.H1 && h1ok) waiting = 'H1';
  if (!move && !waiting) {
    if (hg && fL === 'L2') move = 'L2';
    else if (hg && fL === 'L1' && l1ok) move = 'L1';
    else if (hg && r <= L.L2) waiting = 'L2';
    else if (hg && r <= L.L1 && l1ok) waiting = 'L1';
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
  H1: 'predaj 50 % akcií a kúp zlato', H2: 'predaj všetky akcie a kúp zlato',
  L1: 'predaj 50 % zlata a kúp akcie', L2: 'predaj všetko zlato a kúp akcie',
};
