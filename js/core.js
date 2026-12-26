// Rekenkern: geen DOM, geen netwerk. Afstanden in hele meters, geld in hele centen,
// tarieven in tienduizendsten van een euro (2500 = € 0,25), zodat alles exact blijft.

export const TYPES = {
  HOME: 'Thuis',
  CLIENT: 'Klant / opdracht',
  PROJECT: 'Projectlocatie',
  WORKPLACE: 'Vaste werkplaats',
  OTHER: 'Overig zakelijk',
  EMPLOYER: 'Loondienst',
};
export const VAT = { BUSINESS: 'Zakelijk', COMMUTE: 'Woon-werk', PRIVATE: 'Privé' };
export const IB = { BUSINESS: 'Zakelijk', PRIVATE: 'Privé' };
export const CATEGORIES = ['Brandstof', 'Laden', 'Onderhoud', 'Reparatie', 'Banden', 'Autowassen', 'Overig'];
export const RULES_VERSION = 'NL-2026.1';

/**
 * Voorstel op basis van de locatietypes die de gebruiker zelf heeft ingesteld.
 * Alleen woning <-> vaste werkplaats is woon-werk voor de btw. Hoe vaak je ergens komt telt nooit mee.
 */
export function classify(from, to) {
  const business = (t) => t === 'CLIENT' || t === 'PROJECT' || t === 'OTHER';
  if ((from === 'HOME' && to === 'WORKPLACE') || (from === 'WORKPLACE' && to === 'HOME')) return { ib: 'BUSINESS', vat: 'COMMUTE' };
  // Naar je baan in loondienst is geen rit voor je eigen bedrijf; vanaf daar naar een klant wel.
  if ((from === 'HOME' && to === 'EMPLOYER') || (from === 'EMPLOYER' && to === 'HOME')) return { ib: 'PRIVATE', vat: 'PRIVATE' };
  if (!from || !to) return { ib: null, vat: null };
  if ([from, to].includes('EMPLOYER') && [from, to].includes('WORKPLACE')) return { ib: 'BUSINESS', vat: 'BUSINESS' };
  if (business(from) || business(to)) return { ib: 'BUSINESS', vat: 'BUSINESS' };
  if (from === 'WORKPLACE' && to === 'WORKPLACE') return { ib: 'BUSINESS', vat: 'BUSINESS' };
  return { ib: null, vat: null }; // thuis -> thuis: niet te bepalen
}

export function distanceM(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * 6371009 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const hasPos = (p) => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lon);

/** Dichtstbijzijnde bekende locatie binnen de straal (plus wat GPS-onnauwkeurigheid). */
export function matchLocation(pos, locations) {
  if (!hasPos(pos)) return null;
  const slack = Math.min(pos.acc || 0, 100);
  let best = null;
  for (const l of locations) {
    if (l.deleted || !hasPos(l)) continue;
    const d = distanceM(pos, l);
    if (d <= (l.radius || 200) + slack && (!best || d < best.d)) best = { l, d };
  }
  return best ? best.l : null;
}

/* ---------- geld, kilometers, datums ---------- */

const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
export function euro(cents) {
  const a = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}€ ${group(String(Math.floor(a / 100)))},${String(a % 100).padStart(2, '0')}`;
}
export function km(m, dec = 1) {
  const f = 10 ** dec;
  const n = Math.round((m * f) / 1000);
  const whole = group(String(Math.floor(n / f)));
  return dec ? `${whole},${String(n % f).padStart(dec, '0')}` : whole;
}
export const rateText = (r4) => `€ ${(r4 / 10000).toFixed(r4 % 100 ? 4 : 2).replace('.', ',')}`;

/** Leest "1.234,56", "1234.56" en "47,2" als geheel getal in 1/scale. null als het geen getal is. */
export function parseNum(text, scale) {
  let s = String(text ?? '').replace(/[€\s]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s) * scale);
}
export const parseKm = (t) => parseNum(t, 1000);
export const parseEuro = (t) => parseNum(t, 100);
/** Kilometerstand: hele kilometers, punten zijn hier altijd duizendtallen. */
export function parseOdo(t) {
  const s = String(t ?? '').replace(/[.\s]/g, '');
  return /^\d+$/.test(s) ? Number(s) : null;
}

/** meters x tarief -> centen, half omhoog afgerond. */
export const amountCents = (sumMeterRate) => Math.floor((sumMeterRate + 50000) / 100000);
export const legYear = (l) => new Date(l.start).getFullYear();
export const legRate = (l, rates) => l.rate ?? rates[legYear(l)] ?? null;

/* ---------- overzichten ---------- */

export const counts = (l) => !l.deleted && l.status === 'done';

export function totals(legs, rates) {
  let meters = 0, sum = 0, n = 0, noRate = 0;
  for (const l of legs) {
    if (!counts(l) || l.ib !== 'BUSINESS') continue;
    const r = legRate(l, rates);
    meters += l.meters; n++;
    if (r == null) noRate++; else sum += l.meters * r;
  }
  return { n, meters, cents: amountCents(sum), noRate };
}

export function yearReport(state, year) {
  const legs = state.legs.filter((l) => counts(l) && legYear(l) === year).sort((a, b) => a.start.localeCompare(b.start));
  const ib = totals(legs, state.settings.rates);
  const months = Array.from({ length: 12 }, (_, m) => totals(legs.filter((l) => new Date(l.start).getMonth() === m), state.settings.rates));
  const sumVat = (v) => legs.filter((l) => l.vat === v).reduce((a, l) => a + l.meters, 0);
  const vatM = sumVat('BUSINESS'), commuteM = sumVat('COMMUTE');
  const o = state.odo[year] || {};
  let totalKm = null, odoError = null;
  if (o.start != null && o.end != null) {
    if (o.end < o.start) odoError = 'De eindstand is lager dan de beginstand.';
    else totalKm = o.end - o.start;
  } else if (o.total != null) totalKm = o.total;
  const totalM = totalKm == null ? null : totalKm * 1000;
  if (totalM != null && ib.meters > totalM) odoError = 'Je zakelijke kilometers zijn hoger dan het totaal dat je hebt gereden.';
  const share = totalM && !odoError ? vatM / totalM : null;
  const expenses = state.expenses.filter((e) => !e.deleted && e.date.startsWith(`${year}-`)).sort((a, b) => a.date.localeCompare(b.date));
  const vatCents = expenses.reduce((a, e) => a + (e.vat || 0), 0);
  // Eerst vermenigvuldigen, dan pas delen: het percentage wordt nooit tussentijds afgerond.
  const claimCents = share == null ? null : Math.round((vatCents * vatM) / totalM);
  return { year, legs, ib, months, vatM, commuteM, totalKm, totalM, odoError, share, expenses, vatCents, claimCents, odo: o };
}

/** Wat moet er nog gebeuren voordat het jaar klopt? Alleen uitzonderingen. */
export function issues(state, year) {
  const out = [];
  const live = state.legs.filter((l) => !l.deleted && legYear(l) === year);
  const open = live.filter((l) => l.status === 'open').length;
  if (open) out.push(`${open} ${open === 1 ? 'rit wacht' : 'ritten wachten'} op controle`);
  const noPurpose = live.filter((l) => l.status === 'done' && l.ib === 'BUSINESS' && !l.purpose && !l.client).length;
  if (noPurpose) out.push(`${noPurpose} ${noPurpose === 1 ? 'rit' : 'ritten'} zonder klant of doel`);
  const missing = missingLegs(state).filter((g) => new Date(g.start).getFullYear() === year).length;
  if (missing) out.push(`${missing} mogelijk vergeten ${missing === 1 ? 'rit' : 'ritten'}`);
  if (state.settings.rates[year] == null) out.push(`Geen kilometertarief voor ${year}`);
  const r = yearReport(state, year);
  if (r.odoError) out.push(r.odoError);
  else if (r.totalKm == null) out.push('Kilometerstanden nog niet ingevuld');
  const noVat = r.expenses.filter((e) => e.vat == null).length;
  if (noVat) out.push(`${noVat} autokosten zonder btw-bedrag`);
  return out;
}

/**
 * Vergeten ritten: als een rit ergens anders begint dan waar de vorige eindigde, ontbreekt er iets.
 * Weggegooide (privé)ritten tellen mee in de ketting, zodat die geen valse melding geven.
 */
export function missingLegs(state) {
  const type = (e) => state.locations.find((l) => l.id === e.locId)?.type;
  const chain = state.legs.concat(state.active ? [state.active] : [])
    .filter((l) => !l.noChain).sort((a, b) => a.start.localeCompare(b.start));
  const out = [];
  for (let i = 1; i < chain.length; i++) {
    const p = chain[i - 1], n = chain[i];
    if (!hasPos(p.to) || !hasPos(n.from) || p.to.locId && p.to.locId === n.from.locId) continue;
    if (distanceM(p.to, n.from) < 700) continue;
    // Thuis naar je baan hoef je niet bij te houden, dus dat is geen vergeten rit.
    if (classify(type(p.to), type(n.from)).ib === 'PRIVATE') continue;
    const id = `${p.id}>${n.id}`;
    if (!state.dismissed.includes(id)) out.push({ id, from: p.to, to: n.from, start: p.end || p.start, before: n.start });
  }
  return out.reverse();
}

/** Laatst bevestigde afstand tussen dezelfde twee locaties (ook omgekeerd). */
export function knownDistance(legs, fromId, toId) {
  if (!fromId || !toId || fromId === toId) return null;
  const hit = legs.filter((l) => counts(l) && l.meters > 0 &&
    ((l.from.locId === fromId && l.to.locId === toId) || (l.from.locId === toId && l.to.locId === fromId)))
    .sort((a, b) => b.start.localeCompare(a.start))[0];
  return hit ? hit.meters : null;
}

/** Vul klant, doel en voorstel in vanuit de locaties. Een eigen keuze blijft altijd staan. */
export function applySuggestion(leg, locations) {
  const get = (e) => locations.find((l) => l.id === e?.locId);
  const f = get(leg.from), t = get(leg.to);
  const type = (e, l) => l?.type ?? e?.type ?? null;
  if (!leg.manualClass) Object.assign(leg, classify(type(leg.from, f), type(leg.to, t)));
  const site = [t, f].find((l) => l && ['CLIENT', 'PROJECT', 'OTHER'].includes(l.type));
  if (!leg.client && site) leg.client = site.client || site.name;
  if (!leg.purpose && leg.vat === 'COMMUTE') leg.purpose = 'Woon-werk';
  return leg;
}

/* ---------- Siri / Opdrachten ---------- */

/** Regels: START;2026-12-22T08:01:00+01:00;51,16;5,84 — dubbele regels worden overgeslagen. */
export function parseSiriLog(text, seen = []) {
  const known = new Set(seen);
  const ev = [];
  const errors = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [kind, when, la, lo] = line.split(';').map((s) => s.trim());
    const t = Date.parse(when);
    const lat = Number(String(la).replace(',', '.')), lon = Number(String(lo).replace(',', '.'));
    if (!/^(START|STOP)$/i.test(kind) || !Number.isFinite(t) || !hasPos({ lat, lon })) { errors.push(line); continue; }
    const key = `${kind.toUpperCase()}${new Date(t).toISOString()}`;
    if (known.has(key)) continue;
    known.add(key);
    ev.push({ kind: kind.toUpperCase(), at: new Date(t).toISOString(), lat, lon, key });
  }
  ev.sort((a, b) => a.at.localeCompare(b.at));
  const pairs = [];
  const used = [];
  let start = null;
  for (const e of ev) {
    if (e.kind === 'START') start = e;
    else if (start) { pairs.push({ start, stop: e }); used.push(start.key, e.key); start = null; }
  }
  return { pairs, used, pending: start, errors };
}

/* ---------- eerdere administratie ---------- */

const norm = (a) => String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** Voegt ritten en plekken toe zonder iets te vervangen. Twee keer inlezen geeft geen dubbele ritten. */
export function mergeImport(state, file) {
  const ids = new Map();
  for (const l of file.locations) {
    const same = state.locations.find((x) => !x.deleted && (x.id === l.id || norm(x.address) === norm(l.address) || (l.type === 'HOME' && x.type === 'HOME')));
    if (same) ids.set(l.id, same.id); else { state.locations.push({ ...l }); ids.set(l.id, l.id); }
  }
  const have = new Set(state.legs.map((l) => l.id));
  let added = 0;
  for (const l of file.legs) {
    if (have.has(l.id)) continue;
    const end = (e) => ({ ...e, locId: ids.get(e.locId) ?? e.locId });
    state.legs.push({ ...l, from: end(l.from), to: end(l.to) });
    added++;
  }
  return { added, skipped: file.legs.length - added };
}
