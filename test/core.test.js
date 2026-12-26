import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../js/core.js';

const L = (id, type, lat, lon) => ({ id, name: id, type, lat, lon, radius: 200 });
const locs = [L('thuis', 'HOME', 51.165, 5.842), L('kantoor', 'WORKPLACE', 51.2, 5.98), L('klant', 'CLIENT', 50.8514, 5.691)];
const at = (id) => { const l = locs.find((x) => x.id === id); return { locId: id, lat: l.lat, lon: l.lon }; };
let n = 0;
const leg = (f, t, meters, o = {}) => C.applySuggestion({ id: `l${++n}`, start: '2026-06-01T08:00:00Z', end: '2026-06-01T09:00:00Z', from: at(f), to: at(t), meters, status: 'done', rate: 2500, ...o }, locs);
const state = (o = {}) => ({ settings: { rates: { 2026: 2500 } }, locations: locs, legs: [], expenses: [], odo: {}, dismissed: [], active: null, ...o });

test('classificatietabel', () => {
  const t = (a, b) => C.classify(a, b).vat;
  assert.equal(t('HOME', 'CLIENT'), 'BUSINESS');
  assert.equal(t('CLIENT', 'HOME'), 'BUSINESS');
  assert.equal(t('HOME', 'WORKPLACE'), 'COMMUTE');
  assert.equal(t('WORKPLACE', 'HOME'), 'COMMUTE');
  assert.equal(t('CLIENT', 'WORKPLACE'), 'BUSINESS');
  assert.equal(t('WORKPLACE', 'CLIENT'), 'BUSINESS');
  assert.equal(t('CLIENT', 'CLIENT'), 'BUSINESS');
  assert.equal(C.classify('HOME', 'WORKPLACE').ib, 'BUSINESS');
  assert.equal(t('HOME', null), null);
  assert.equal(t('HOME', 'HOME'), null);
});

test('loondienst: thuis-werkgever privé, werkgever-klant zakelijk, geen melding vergeten rit', () => {
  assert.deepEqual(C.classify('HOME', 'EMPLOYER'), { ib: 'PRIVATE', vat: 'PRIVATE' });
  assert.deepEqual(C.classify('EMPLOYER', 'HOME'), { ib: 'PRIVATE', vat: 'PRIVATE' });
  assert.deepEqual(C.classify('EMPLOYER', 'CLIENT'), { ib: 'BUSINESS', vat: 'BUSINESS' });
  assert.deepEqual(C.classify('CLIENT', 'EMPLOYER'), { ib: 'BUSINESS', vat: 'BUSINESS' });
  assert.equal(C.classify('EMPLOYER', null).ib, null);
  const baan = { ...L('baan', 'EMPLOYER', 50.95, 5.77) };
  const a = leg('klant', 'thuis', 1, { start: '2026-06-01T08:00:00Z' });
  const b = { ...leg('thuis', 'klant', 1, { start: '2026-06-02T12:00:00Z' }), from: { locId: 'baan', lat: baan.lat, lon: baan.lon } };
  assert.equal(C.missingLegs(state({ locations: [...locs, baan], legs: [a, b] })).length, 0);
});

test('thuis > klant > kantoor > thuis = 85 km, € 21,25, 65 btw, 20 woon-werk', () => {
  const r = C.yearReport(state({ legs: [leg('thuis', 'klant', 40000), leg('klant', 'kantoor', 25000), leg('kantoor', 'thuis', 20000)] }), 2026);
  assert.deepEqual([r.ib.meters, r.ib.cents, r.vatM, r.commuteM], [85000, 2125, 65000, 20000]);
});

test('btw: 1350 x 8300/22000 = 509,32', () => {
  const s = state({ legs: [leg('thuis', 'klant', 8300000), leg('kantoor', 'thuis', 2100000)], odo: { 2026: { start: 10000, end: 32000 } }, expenses: [{ date: '2026-02-02', vat: 135000 }] });
  const r = C.yearReport(s, 2026);
  assert.equal(r.claimCents, 50932);
  assert.equal((r.share * 100).toFixed(2), '37.73');
  assert.equal(r.ib.meters, 10400000);
});

test('afronding: 12.486,3 km x 0,25 = 3.121,58', () => {
  assert.equal(C.euro(C.amountCents(12486300 * 2500)), '€ 3.121,58');
  assert.equal(C.km(12486300), '12.486,3');
});

test('open, privé en verwijderde ritten tellen niet mee', () => {
  const s = state({ legs: [leg('thuis', 'klant', 1000, { status: 'open' }), leg('thuis', 'klant', 1000, { deleted: true }), { ...leg('thuis', 'klant', 1000), ib: 'PRIVATE' }] });
  assert.equal(C.yearReport(s, 2026).ib.n, 0);
});

test('tarief per rit blijft staan na tariefwijziging; ontbrekend tarief wordt gemeld', () => {
  assert.equal(C.totals([leg('thuis', 'klant', 100000)], { 2026: 3000 }).cents, 2500);
  assert.equal(C.totals([leg('thuis', 'klant', 1000, { rate: null, start: '2027-03-01T08:00:00Z' })], { 2026: 2500 }).noRate, 1);
});

test('kilometerstanden: fouten geven geen percentage', () => {
  assert.equal(C.yearReport(state({ odo: { 2026: { start: 5, end: 4 } } }), 2026).share, null);
  const r = C.yearReport(state({ legs: [leg('thuis', 'klant', 9000)], odo: { 2026: { total: 5 } } }), 2026);
  assert.ok(r.odoError); assert.equal(r.share, null);
});

test('vergeten rit wordt herkend, weggegooide privérit niet als gat gezien', () => {
  const a = leg('thuis', 'klant', 1, { start: '2026-06-01T08:00:00Z' });
  const b = leg('kantoor', 'thuis', 1, { start: '2026-06-01T17:00:00Z' });
  const g = C.missingLegs(state({ legs: [a, b] }));
  assert.equal(g.length, 1);
  assert.deepEqual([g[0].from.locId, g[0].to.locId], ['klant', 'kantoor']);
  const priv = leg('klant', 'kantoor', 1, { start: '2026-06-01T12:00:00Z', deleted: true });
  assert.equal(C.missingLegs(state({ legs: [a, priv, b] })).length, 0);
  assert.equal(C.missingLegs(state({ legs: [a, b], dismissed: [g[0].id] })).length, 0);
});

test('locatieherkenning en bekende afstand', () => {
  assert.equal(C.matchLocation({ lat: 51.1655, lon: 5.842 }, locs).id, 'thuis');
  assert.equal(C.matchLocation({ lat: 51.18, lon: 5.842 }, locs), null);
  assert.equal(C.knownDistance([leg('thuis', 'klant', 47200)], 'klant', 'thuis'), 47200);
});

test('eigen keuze wordt niet overschreven', () => {
  assert.equal(C.applySuggestion({ from: at('thuis'), to: at('klant'), ib: 'BUSINESS', vat: 'PRIVATE', manualClass: true }, locs).vat, 'PRIVATE');
});

test('invoer', () => {
  assert.equal(C.parseKm('47,2'), 47200);
  assert.equal(C.parseKm('47.2'), 47200);
  assert.equal(C.parseEuro('1.234,56'), 123456);
  assert.equal(C.parseEuro('abc'), null);
  assert.equal(C.parseOdo('41.250'), 41250);
});

test('Siri-log: paren, dubbel inlezen, losse start', () => {
  const t = 'START;2026-12-22T08:00:00+01:00;51,165;5,842\nSTOP;2026-12-22T08:45:00+01:00;50.8514;5.691\nrommel\nSTART;2026-12-22T17:00:00+01:00;50.85;5.69';
  const r = C.parseSiriLog(t);
  assert.equal(r.pairs.length, 1); assert.equal(r.errors.length, 1); assert.ok(r.pending);
  assert.equal(C.parseSiriLog(t, r.used).pairs.length, 0);
});

test('eerdere ritten inlezen: niets overschreven, niet dubbel', () => {
  const s = state({ locations: [{ id: 'eigen', name: 'Thuis', type: 'HOME', address: 'Anders', lat: 1, lon: 1 }], legs: [leg('thuis', 'klant', 1000)] });
  const file = { kind: 'ritten-import', locations: [{ id: 'i1', name: 'Thuis', type: 'HOME', address: 'Straat 1 Dorp' }, { id: 'i2', name: 'X', type: 'CLIENT', address: 'Weg 2 Stad' }],
    legs: [{ ...leg('thuis', 'klant', 31000), id: 'imp1', from: { locId: 'i1' }, to: { locId: 'i2' }, noChain: true }] };
  assert.deepEqual(C.mergeImport(s, file), { added: 1, skipped: 0 });
  assert.equal(s.legs[1].from.locId, 'eigen');
  assert.equal(s.locations.length, 2);
  assert.deepEqual(C.mergeImport(s, file), { added: 0, skipped: 1 });
  assert.equal(s.locations.length, 2);
});
