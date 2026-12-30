import * as C from './core.js';
import * as DB from './db.js';
import * as Net from './net.js';
import * as Out from './export.js';

let S;
let view = { name: 'rijden' };
let draft = null;
let year = new Date().getFullYear();
let busy = false;
let month = new Date().getMonth(); // maand in de uitsplitsing
let monthBack = 'rijden';

const $ = (q) => document.querySelector(q);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const uid = () => crypto.randomUUID();
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const at = (l, k = 'start') => (l.noTime ? '' : hm(l[k]));
const day = (iso) => new Date(iso).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' });
const loc = (id) => S.locations.find((l) => l.id === id && !l.deleted);
const place = (e) => loc(e?.locId)?.name || e?.name || e?.address || (C.hasPos(e) ? 'Nieuwe locatie' : 'Nog onbekend');

let chain = Promise.resolve();
function persist() {
  const snap = JSON.parse(JSON.stringify(S));
  chain = chain.then(() => DB.save(snap)).catch((e) => alert(`Opslaan op je telefoon is mislukt: ${e.message}. Maak een back-up en probeer het opnieuw.`));
  return chain;
}
const CHIPS = { HOME: 'Thuis', CLIENT: 'Klant', PROJECT: 'Project', WORKPLACE: 'Kantoor', OTHER: 'Overig', EMPLOYER: 'Loondienst' };
let toastT;
function toast(t) { const el = $('#toast'); el.textContent = t; el.className = 'on'; clearTimeout(toastT); toastT = setTimeout(() => { el.className = ''; }, 3500); }
function go(name, p = {}) { view = { name, ...p }; render(); scrollTo(0, 0); }

/* ---------- rit starten en stoppen ---------- */

const newLeg = (o) => ({ id: uid(), start: new Date().toISOString(), end: null, from: {}, to: {}, meters: null, distSource: null, client: '', purpose: '', ib: null, status: 'open', method: 'BUTTON', log: [], ...o });
const setPoint = (e, pos) => { const m = C.matchLocation(pos, S.locations); Object.assign(e, pos, m ? { locId: m.id, address: m.address || '' } : {}); };

/** Tijd ligt al vast; de plek volgt. apply(pos) wordt op de opgeslagen rit toegepast. */
async function locate(apply) {
  busy = true; render();
  let err = null;
  try { apply(await Net.getPosition()); } catch (e) { err = e; }
  busy = false;
  await persist();
  return err;
}

async function startTrip() {
  if (S.active || busy) return;
  const a = S.active = newLeg({});
  await persist();
  const err = await locate((p) => setPoint(a.from, p));
  render();
  if (err) alert(`${err.message}\n\nDe rit loopt wel; je vertrektijd is vastgelegd. De vertrekplek vul je straks zelf in.`);
}

const LATE = 5 * 36e5;
async function stopTrip(goOn) {
  if (!S.active || busy) return;
  const l = S.active;
  l.end = new Date().toISOString();
  S.legs.push(l);
  S.active = goOn ? newLeg({ start: l.end }) : null;
  const next = S.active;
  await persist();
  // Uren later pas gestopt? Dan is dit waarschijnlijk niet de plek waar je aankwam.
  const late = !goOn && Date.now() - Date.parse(l.start) > LATE;
  if (late) l.late = true;
  const err = late ? null : await locate((p) => { setPoint(l.to, p); if (next) setPoint(next.from, p); });
  C.applySuggestion(l, S.locations);
  await persist();
  if (goOn) { toast('Tussenstop vastgelegd. De rit loopt door.'); render(); } else openLeg(l.id);
  if (err) alert(`${err.message}\n\nKies zelf waar je bent aangekomen.`);
  enrich();
}

/** Afstand en adressen opzoeken voor ritten die nog wachten. Lukt het niet, dan later opnieuw. */
let enriching = false;
async function enrich() {
  if (enriching || !navigator.onLine) return;
  enriching = true;
  let repaired = false;
  try {
    const todo = S.legs.filter((l) => l.status === 'open' && !l.deleted);
    for (const l of S.active ? [...todo, S.active] : todo) {
      let changed = false;
      for (const e of [l.from, l.to]) if (C.hasPos(e) && !e.locId && !e.address) { const a = await Net.addressOf(e); if (a) { e.address = a; changed = true; } }
      if (l.end && l.meters == null) changed = (await fillDistance(l)) || changed;
      if (!changed) continue;
      await persist();
      if (draft?.id === l.id) {
        for (const k of ['from', 'to']) if (!draft[k].address && draft[k].lat === l[k].lat) draft[k].address = l[k].address;
        if (draft.meters == null && !draft.kmText && sameEnds(draft, l)) Object.assign(draft, { meters: l.meters, distSource: l.distSource });
      }
      renderSoon();
    }
    // Plekken uit een import hebben alleen een adres. Rustig opzoeken: hooguit één per seconde.
    for (const l of S.locations) {
      if (l.deleted || !l.address || l.checked) continue;
      try {
        const p = await Net.exactAddress(l.address);
        const wrong = p && C.hasPos(l) && C.distanceM(p, l) > 1000;
        if (p && (wrong || !C.hasPos(l))) Object.assign(l, p);
        Object.assign(l, { lookup: true, checked: true });
        if (wrong) { C.recheckLegs(S, l); repaired = true; }
        await persist();
      } catch { break; }
      await new Promise((ok) => setTimeout(ok, 1200));
      if (view.name === 'meer') renderSoon();
    }
  } finally { enriching = false; }
  if (repaired) { renderSoon(); enrich(); }
}
/** Niet opnieuw opbouwen terwijl er een vinger op een knop staat: dan gaat die tik verloren. */
let down = false, soonT;
addEventListener('pointerdown', () => { down = true; }, true);
for (const e of ['pointerup', 'pointercancel']) addEventListener(e, () => { down = false; }, true);
function renderSoon() {
  clearTimeout(soonT);
  soonT = setTimeout(() => (down ? renderSoon() : !typing() && render()), 150);
}
const typing = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) && document.activeElement.type !== 'checkbox';
const sameEnds = (a, b) => ['from', 'to'].every((k) => a[k].lat === b[k].lat && a[k].lon === b[k].lon);

async function fillDistance(l) {
  const known = l.skipKnown ? null : C.knownDistance(S.legs, l.from.locId, l.to.locId);
  if (known) { l.meters = known; l.distSource = 'known'; return true; }
  if (!C.hasPos(l.from) || !C.hasPos(l.to)) return false;
  const m = await Net.routeMeters(l.from, l.to);
  if (m == null) return false;
  l.meters = m; l.distSource = 'route';
  return true;
}

/* ---------- rit controleren / bewerken ---------- */

function openLeg(id) { openDraft(structuredClone(S.legs.find((l) => l.id === id))); }
function openDraft(d) {
  draft = d;
  C.applySuggestion(draft, S.locations);
  go('rit');
  if (draft.meters == null) recalc();
}
async function recalc() {
  const d = draft;
  if (d.distSource === 'own') return;
  d.meters = null; d.distSource = null; d.calc = true; render();
  const probe = structuredClone(d);
  const ok = await fillDistance(probe).catch(() => false);
  if (draft !== d || !sameEnds(probe, d) || probe.from.locId !== d.from.locId || probe.to.locId !== d.to.locId) return;
  d.calc = false;
  if (ok && d.distSource !== 'own') Object.assign(d, { meters: probe.meters, distSource: probe.distSource });
  if (view.name === 'rit' && !typing()) renderSoon();
  else { const el = $('#km'); if (el && d.meters != null && document.activeElement !== el) { el.value = C.km(d.meters); el.style.setProperty('--n', kmLen(el.value)); } }
}
/** Gekozen plek uit de lijst. Zonder kaartpunt zoeken we het adres op; de GPS-plek telt alleen bij hetzelfde adres. */
async function pickPlace(k, l) {
  const d = draft, was = d[k];
  const gps = C.hasPos(was) && !was.locId ? { lat: was.lat, lon: was.lon } : was.gps;
  d.manualClass = false;
  if (!l) { d[k] = {}; return endsChanged(); }
  if (!C.hasPos(l) && gps && !was.locId && C.norm(was.address) === C.norm(l.address)) { Object.assign(l, gps); persist(); }
  const e = d[k] = { locId: l.id, lat: l.lat, lon: l.lon, address: l.address, gps };
  endsChanged();
  if (C.hasPos(l) || !l.address) return;
  const p = await Net.exactAddress(l.address).catch(() => null);
  if (p) { Object.assign(l, p, { checked: true }); persist(); }
  if (draft !== d || d[k] !== e) return;
  if (p) { Object.assign(e, p); recalc(); }
}
/** Afstand opnieuw opzoeken met de kaartpunten zoals ze nu bekend zijn. */
function refreshDistance() {
  for (const k of ['from', 'to']) { const l = loc(draft[k].locId); if (l && C.hasPos(l)) Object.assign(draft[k], { lat: l.lat, lon: l.lon }); }
  draft.distSource = null; draft.kmText = undefined; draft.skipKnown = true;
  recalc();
}
function endsChanged() {
  // Klant en doel uit het oude voorstel vervallen, eigen invoer blijft.
  if (!draft.ownClient) draft.client = '';
  if (!draft.ownPurpose) draft.purpose = '';
  C.applySuggestion(draft, S.locations);
  recalc();
}

const LABELS = { from: 'Van', to: 'Naar', start: 'Vertrek', end: 'Aankomst', meters: 'Afstand', client: 'Klant', purpose: 'Doel', ib: 'Aftrek' };
function saveDraft() {
  const d = draft;
  if (d.meters == null || d.meters <= 0) return alert('Vul de afstand in.');
  if (!d.ib) return alert('Kies wat voor locatie dit is, of kies zelf Zakelijk of Privé.');
  for (const k of ['from', 'to']) {
    const e = d[k];
    const near = !e.locId && C.matchLocation(e, S.locations);
    if (near) { d[k] = { lat: e.lat, lon: e.lon, address: near.address, locId: near.id }; continue; }
    if (e.locId || !e.type || e.remember === false || !C.hasPos(e)) continue;
    const name = (e.name || e.address || C.TYPES[e.type]).trim();
    const l = { id: uid(), name, type: e.type, client: e.type === 'CLIENT' ? (d.client || name) : '', address: e.address || '', lat: e.lat, lon: e.lon, radius: 200 };
    l.checked = true;
    S.locations.push(l);
    d[k] = { lat: e.lat, lon: e.lon, address: l.address, locId: l.id };
    // Andere ritten die nog wachten kennen deze plek nu ook.
    for (const o of S.legs) if (o.status === 'open' && !o.deleted) { for (const q of ['from', 'to']) if (!o[q].locId && C.matchLocation(o[q], [l])) o[q].locId = l.id; C.applySuggestion(o, S.locations); }
    if (S.active && !S.active.from.locId && C.matchLocation(S.active.from, [l])) S.active.from.locId = l.id;
  }
  if (!d.client && d.to.type === 'CLIENT') d.client = d.to.name || '';
  C.applySuggestion(d, S.locations);
  if (!d.end || d.end < d.start) d.end = d.start;
  const i = S.legs.findIndex((l) => l.id === d.id);
  const old = S.legs[i];
  if (old?.status === 'done') {
    const show = (l, k) => (k === 'from' || k === 'to' ? place(l[k]) : k === 'meters' ? `${C.km(l.meters)} km` : k === 'start' || k === 'end' ? `${day(l[k])} ${hm(l[k])}` : k === 'ib' ? C.IB[l.ib] : l[k]);
    for (const k of Object.keys(LABELS)) if (show(old, k) !== show(d, k)) d.log.push({ at: new Date().toISOString(), what: LABELS[k], old: show(old, k), new: show(d, k) });
  }
  const y = C.legYear(d);
  if (d.rate == null || (old && C.legYear(old) !== y)) d.rate = S.settings.rates[y] ?? null;
  d.status = 'done';
  for (const k of ['from', 'to']) delete d[k].gps;
  for (const k of ['skipKnown', 'late', 'calc', 'kmText', 'ownClient', 'ownPurpose', 'gap']) delete d[k];
  if (i < 0) S.legs.push(d); else S.legs[i] = d;
  draft = null;
  persist();
  toast(`Opgeslagen: ${C.km(d.meters)} km`);
  go(view.back || 'rijden');
  enrich();
}
function trashDraft() {
  if (!confirm('Deze rit weggooien? Hij telt dan nergens mee.')) return;
  const l = S.legs.find((x) => x.id === draft.id);
  if (l) { l.deleted = true; l.log.push({ at: new Date().toISOString(), what: 'Weggegooid', old: '', new: '' }); persist(); }
  draft = null;
  go('rijden');
}
function forgotten(gap) {
  const last = S.legs.filter((l) => C.hasPos(l.to)).sort((a, b) => (b.end || b.start).localeCompare(a.end || a.start))[0];
  const now = new Date();
  openDraft(newLeg({ method: 'MANUAL', gap: gap?.id, start: gap?.start || now.toISOString(), end: gap ? (gap.before) : now.toISOString(), from: structuredClone(gap?.from || last?.to || {}), to: structuredClone(gap?.to || {}) }));
}

/* ---------- schermen ---------- */

const ICONS = {
  rijden: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.4"/><path d="M3.4 10.6 9.7 11.4M20.6 10.6l-6.3.8M12 14.4V21"/>',
  ritten: '<circle cx="6" cy="18" r="2.6"/><circle cx="18" cy="6" r="2.6"/><path d="M6.3 15.2A9 9 0 0 1 15.2 6.3"/>',
  jaar: '<path d="M5 20v-7M12 20V4M19 20v-10"/>',
  meer: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/>',
  next: '<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>',
  back: '<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>', plus: '<path d="M12 5v14M5 12h14"/>', play: '<path d="M7.5 4.8v14.4L19 12z" fill="currentColor"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
  flag: '<path d="M6 21V4h11l-2.4 4L17 12H6"/>', bell: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.2M12 16.2v.1"/>', check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', save: '<path d="M12 4v11M7.5 11l4.5 4.5L16.5 11M5 20h14"/>',
  EMPLOYER: '<rect x="5" y="6" width="14" height="14.5" rx="2.5"/><path d="M10 3.5h4V8h-4zM8.8 17.3a3.3 3.3 0 0 1 6.4 0"/><circle cx="12" cy="12.2" r="1.8"/>',
  HOME: '<path d="M4 11 12 4.5 20 11v8.500h-5.500V14h-5v5.500H4z"/>', CLIENT: '<path d="M4 8.500h16V19H4zM9 8.500V5.500h6v3M4 13h16"/>', PROJECT: '<path d="M4 8h4l1.5-2.500h5L16 8h4v11H4z"/><circle cx="12" cy="13" r="3.2"/>', WORKPLACE: '<path d="M6 20V4.500h8V20M14 10h4.500v10M4 20h16.500M9 8.500h2M9 12h2M9 15.500h2"/>', OTHER: '<path d="M12 21s-6.5-5.7-6.5-11a6.5 6.5 0 0 1 13 0c0 5.3-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
};
const ico = (n) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;
const badge = (n, hot) => `<span class="badge${hot ? ' hot' : ''}">${ico(n)}</span>`;
const head = (t, back, sub) => `<header>${back ? `<button class="round" data-act="go" data-v="${back}" aria-label="Terug">${ico('back')}</button>` : ''}<div><h1>${esc(t)}</h1>${sub ? `<p>${sub}</p>` : ''}</div></header>`;
const saveBar = (act) => `<div class="savebar"><button class="main" data-act="${act}">OPSLAAN</button></div>`;
const note = (icon, html) => card(`${badge(icon, true)}<div>${html}</div>`, 'note');
/** Staafjes per maand; de lopende maand in koper. */
const bars = (vals, now, tall) => { const max = Math.max(...vals, 1); return `<div class="bars${tall ? ' tall' : ''}" aria-hidden="true">${vals.map((v, i) => `<i${i === now ? ' class="now"' : ''} style="height:${Math.round((v / max) * 100)}%"></i>`).join('')}</div>`; };
const card = (h, c = '') => `<section class="card ${c}">${h}</section>`;
const field = (l, attrs, v = '') => `<label class="f"><span>${l}</span><input ${attrs} value="${esc(v)}"></label>`;
const seg = (act, opts, val) => `<div class="seg">${Object.entries(opts).map(([k, t]) => `<button data-act="${act}" data-v="${k}" aria-pressed="${k === String(val)}">${esc(t)}</button>`).join('')}</div>`;
/** Breedte van het kilometerveld volgt het getal; leestekens zijn smal. */
const kmLen = (t) => Math.max(1, [...String(t)].reduce((a, c) => a + (/[.,]/.test(c) ? 0.45 : 1), 0));
const monthName = (y, m) => new Date(y, m, 1).toLocaleDateString('nl-NL', { month: 'long' }).replace(/^./, (c) => c.toUpperCase());
const sum = (t) => `<small>Aftrekbaar voor de inkomstenbelasting</small><p class="hero num">${C.euro(t.cents)}</p><small>${C.km(t.meters)} zakelijke km in ${t.n} ${t.n === 1 ? 'rit' : 'ritten'}</small>`;
const axis = (labels, now) => `<div class="axis" aria-hidden="true">${labels.map((c, i) => `<span${i === now ? ' class="now"' : ''}>${c}</span>`).join('')}</div>`;
const legRow = (l, withDate) => { const d = new Date(l.start); return `<button class="row" data-act="leg" data-id="${l.id}">${withDate !== false ? `<span class="date${l.status === 'open' ? ' hot' : ''}"><strong>${d.getDate()}</strong>${d.toLocaleDateString('nl-NL', { month: 'short' }).replace('.', '')}</span>` : ''}<span><b>${esc(place(l.from))} → ${esc(place(l.to))}</b><small>${esc([at(l), l.method === 'IMPORT' ? l.purpose : l.client !== place(l.to) && l.client !== place(l.from) && l.client, l.ib === 'PRIVATE' && 'privé', l.method === 'MANUAL' && 'handmatig'].filter(Boolean).join(' · '))}</small></span><em>${l.meters == null ? '…' : `${C.km(l.meters)} km`}</em></button>`; };

const V = {
  setup() {
    return `${head('Welkom bij Ritten', null, 'Je zakelijke kilometers, zonder Excel.')}
    ${card(`<p>Druk op START als je wegrijdt en op STOP als je er bent. Je telefoon mag onderweg op slot. De app zoekt de afstand op en onthoudt je klanten.</p>
      ${field('Je naam', 'data-set="name" autocomplete="name"', S.settings.name)}
      ${field('Bedrijf', 'data-set="company"', S.settings.company)}
      ${field('Auto', 'data-set="car" placeholder="Bijv. Volkswagen Golf"', S.settings.car)}
      ${field('Kenteken', 'data-set="plate" autocapitalize="characters"', S.settings.plate)}
      <button class="main" data-act="setupDone">Beginnen</button>`)}`;
  },

  rijden() {
    if (S.active) {
      const a = S.active;
      return `<div class="live ${busy ? '' : 'on'}">${head('Rit loopt', null, `Vertrokken ${isoDay(new Date(a.start)) === isoDay(new Date()) ? 'om' : `${day(a.start)},`} ${hm(a.start)}`)}
        ${Date.now() - Date.parse(a.start) > LATE ? note('bell', '<h2>Vergeten te stoppen?</h2><p class="mute">Deze rit loopt al uren. Druk op STOP, dan vul je in waar je bent aangekomen.</p>') : ''}
        <p class="clock" id="clock"></p>
        <p>${busy ? 'Plek vastleggen, houd je scherm nog even aan…' : C.hasPos(a.from) ? `Vertrokken: <b>${esc(place(a.from))}</b><br>Je telefoon mag op slot.` : 'De vertrekplek vul je straks in.'}</p>
        <div class="dial"><button class="big stop" data-act="stop" ${busy ? 'disabled' : ''}>${ico('stop')}STOP</button></div>
        <button class="alt" data-act="stopover" ${busy ? 'disabled' : ''}>${ico('flag')}Tussenstop</button>
        <button class="link" data-act="cancelTrip" ${busy ? 'disabled' : ''}>Per ongeluk gestart</button></div>`;
    }
    const now = new Date();
    const y = C.yearReport(S, now.getFullYear());
    const m = y.months[now.getMonth()];
    const weeks = Array(Math.ceil(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() / 7)).fill(0);
    for (const l of y.legs) { const d = new Date(l.start); if (l.ib === 'BUSINESS' && d.getMonth() === now.getMonth()) weeks[Math.floor((d.getDate() - 1) / 7)] += l.meters; }
    const open = S.legs.filter((l) => l.status === 'open' && !l.deleted).sort((a, b) => a.start.localeCompare(b.start));
    const gaps = C.missingLegs(S).filter((g) => Date.now() - Date.parse(g.before) < 45 * 864e5).slice(0, 3);
    const since = Date.parse(S.lastBackup || S.created);
    const hour = now.getHours();
    const first = S.settings.name.trim().split(/\s+/)[0];
    return `${head(`${hour < 6 ? 'Goedenacht' : hour < 12 ? 'Goedemorgen' : hour < 18 ? 'Goedemiddag' : 'Goedenavond'}${first ? `, ${first}` : ''}`, null, now.toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' }))}
      <div class="dial"><button class="big" data-act="start" ${busy ? 'disabled' : ''}>${ico('play')}${busy ? '…' : 'START'}</button></div>
      ${open.length ? card(`<h2>Nog opslaan<em>${open.length}</em></h2>${open.map(legRow).join('')}`) : ''}
      ${gaps.map((g) => note('bell', `<h2>Rit vergeten?</h2><p class="mute">${day(g.start)}: je was bij <b>${esc(place(g.from))}</b> en vertrok daarna vanaf <b>${esc(place(g.to))}</b>.</p><div class="two"><button class="main" data-act="gapAdd" data-id="${g.id}">Toevoegen</button><button class="alt" data-act="gapNo" data-id="${g.id}">Was privé</button></div>`)).join('')}
      <div class="tiles"><button class="card tile" data-act="month" data-y="${now.getFullYear()}" data-m="${now.getMonth()}"><small>Deze maand${ico('next')}</small><b>${C.km(m.meters, 0)} <i>km</i></b><em>${C.euro(m.cents)}</em>${bars(weeks, Math.floor((now.getDate() - 1) / 7))}</button>
      <button class="card tile" data-act="months" data-y="${now.getFullYear()}"><small>Dit jaar${ico('next')}</small><b>${C.km(y.ib.meters, 0)} <i>km</i></b><em>${C.euro(y.ib.cents)}</em>${bars(y.months.map((x) => x.meters), now.getMonth())}</button></div>
      ${S.legs.length > 4 && Date.now() - since > 30 * 864e5 ? note('save', '<h2>Tijd voor een back-up</h2><p class="mute">Je ritten staan alleen op deze telefoon.</p><button class="main" data-act="backup">Back-up maken</button>') : ''}
      ${S.legs.some(C.counts) ? card(`<h2>Laatste ritten</h2>${S.legs.filter(C.counts).sort((a, b) => b.start.localeCompare(a.start)).slice(0, 4).map(legRow).join('')}`) : ''}
      <button class="alt" data-act="forgot">${ico('plus')}Rit vergeten? Voeg toe</button>`;
  },

  rit() {
    const d = draft;
    const locs = S.locations.filter((l) => !l.deleted).sort((a, b) => a.name.localeCompare(b.name));
    const twin = !loc(d.from.locId) && !loc(d.to.locId) && C.hasPos(d.from) && C.hasPos(d.to) && C.distanceM(d.from, d.to) < 150;
    const point = (k, title) => {
      const e = d[k];
      const known = loc(e.locId);
      return `<div class="pt ${k}"><small>${title}</small><select data-end="${k}" aria-label="${title}"><option value="">${C.hasPos(e) && !known ? esc(e.address || 'Nieuwe locatie') : 'Kies of zoek een plek'}</option>${locs.map((l) => `<option value="${l.id}" ${l.id === e.locId ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>
      ${known ? '' : `
        ${C.hasPos(e) ? '' : `<div class="find"><input data-q="${k}" value="${esc(e.q || '')}" placeholder="Adres of plaats" enterkeyhint="search" aria-label="Adres zoeken"><button data-act="find" data-v="${k}">Zoek</button></div>
          ${(e.hits || []).map((h, i) => `<button class="row" data-act="hit" data-v="${k}" data-i="${i}"><span>${esc(h.label)}</span></button>`).join('')}
          <button class="link" data-act="here" data-v="${k}">Ik ben hier nu</button>`}
        ${twin && k === 'to' ? '<p class="mute">Dezelfde plek als je vertrek.</p>' : C.hasPos(e) ? `<div class="chips" role="group" aria-label="Wat voor plek is dit?">${Object.entries(CHIPS).map(([t, n]) => `<button data-act="type" data-v="${k}" data-t="${t}" aria-pressed="${e.type === t}">${ico(t)}${n}</button>`).join('')}</div>
          ${e.type ? `${field('Naam', `data-name="${k}" placeholder="${e.type === 'HOME' ? 'Thuis' : 'Bijv. naam van je klant'}"`, e.name || '')}<label class="check"><input type="checkbox" data-rem="${k}" ${e.remember === false ? '' : 'checked'}> Deze plek onthouden</label>` : ''}` : ''}`}</div>`;
    };
    const lost = ['from', 'to'].map((k) => loc(d[k].locId)).find((l) => l && !C.hasPos(l));
    const src = { route: 'Berekend over de weg. Omgereden? Pas het aan.', known: 'Zelfde afstand als je vorige rit hier.', own: 'Zelf ingevuld.', import: 'Uit je eerdere administratie.' }[d.distSource] || (lost && !d.calc ? `${lost.name} staat nog niet op de kaart. Vul de afstand zelf in.` : d.calc ? 'Afstand opzoeken…' : navigator.onLine ? 'Afstand niet gevonden. Vul hem zelf in.' : 'Geen internet. De afstand volgt zodra je weer online bent, of vul hem zelf in.');
    const rate = d.rate ?? S.settings.rates[C.legYear(d)];
    return `${head(d.status === 'done' ? 'Rit' : d.method === 'MANUAL' ? 'Rit toevoegen' : 'Klopt dit?', view.back || 'rijden', d.noTime ? day(d.start) : `${day(d.start)}, ${hm(d.start)}${d.end && hm(d.end) !== hm(d.start) ? ` tot ${isoDay(new Date(d.end)) === isoDay(new Date(d.start)) ? '' : `${day(d.end)}, `}${hm(d.end)}` : ''}`)}
      ${d.status === 'open' && d.end && Date.parse(d.end) - Date.parse(d.start) > LATE ? note('bell', `<h2>Vergeten te stoppen?</h2><p class="mute">Deze rit stond ${Math.round((Date.parse(d.end) - Date.parse(d.start)) / 36e5)} uur aan. Kies hieronder bij Naar waar je toen bent aangekomen. De aankomsttijd kun je aanpassen bij Tijd, klant en doel.</p>`) : ''}
      ${card(`${point('from', 'Van')}${point('to', 'Naar')}`)}
      ${card(`<label><input id="km" data-km style="--n:${kmLen(d.kmText ?? (d.meters == null ? '' : C.km(d.meters)))}" inputmode="decimal" aria-label="Afstand in km" placeholder="0" value="${esc(d.kmText ?? (d.meters == null ? '' : C.km(d.meters)))}"><span>km</span></label><small>${src}</small>${d.calc || !C.hasPos(d.from) || !C.hasPos(d.to) ? '' : '<button class="again" data-act="again">Opnieuw berekenen</button>'}
        ${seg('ib', C.IB, d.ib)}
        <small>${!d.ib ? 'Kies hierboven wat voor plek het is, of kies hier zelf.' : d.ib === 'PRIVATE' ? 'Telt niet mee.' : d.meters && rate ? `Aftrekbaar: <b>${C.euro(C.amountCents(d.meters * rate))}</b>` : 'Telt mee.'}</small>`, 'dist')}
      <details class="card" ${d.method === 'MANUAL' && d.status === 'open' ? 'open' : ''}><summary>Tijd, klant en doel</summary>
        ${field('Datum', 'type="date" data-date', isoDay(new Date(d.start)))}
        <div class="two">${field('Vertrek', 'type="time" data-time="start"', at(d))}${field('Aankomst', 'type="time" data-time="end"', at(d, 'end'))}</div>
        ${field('Klant', 'data-d="client"', d.client)}${field('Doel', 'data-d="purpose" placeholder="Bijv. fotoshoot"', d.purpose)}</details>
      ${d.log.length ? card(`<h2>Wijzigingen</h2>${d.log.map((g) => `<p><small>${day(g.at)} ${hm(g.at)}</small><br>${esc(g.what)}${g.old || g.new ? `: ${esc(g.old || 'leeg')} → ${esc(g.new || 'leeg')}` : ''}</p>`).join('')}`) : ''}
      ${S.legs.some((l) => l.id === d.id) ? '<button class="link danger" data-act="trash">Weggooien</button>' : ''}${saveBar('saveLeg')}`;
  },

  ritten() {
    const legs = S.legs.filter((l) => !l.deleted && C.legYear(l) === year).sort((a, b) => b.start.localeCompare(a.start));
    const byMonth = Map.groupBy ? Map.groupBy(legs, (l) => new Date(l.start).getMonth()) : legs.reduce((m, l) => { const k = new Date(l.start).getMonth(); m.set(k, [...(m.get(k) || []), l]); return m; }, new Map());
    return `${head('Ritten')}${yearPick()}
      ${legs.length ? '' : `<p class="empty">Nog geen ritten in ${year}.</p>`}
      ${[...byMonth].map(([m, ls]) => { const t = C.totals(ls, S.settings.rates); return card(`<h2>${monthName(year, m)}<em>${C.km(t.meters)} km · ${C.euro(t.cents)}</em></h2>${ls.map(legRow).join('')}`); }).join('')}
      <button class="alt" data-act="forgot">${ico('plus')}Rit toevoegen</button>`;
  },

  /** Eén jaar, uitgesplitst per maand. */
  maanden() {
    const r = C.yearReport(S, year), now = new Date();
    const last = year === now.getFullYear() ? now.getMonth() : 11;
    return `${head('Per maand', 'rijden')}${yearPick()}
      ${card(`${sum(r.ib)}${bars(r.months.map((x) => x.meters), year === now.getFullYear() ? now.getMonth() : -1, true)}${axis([...'JFMAMJJASOND'], year === now.getFullYear() ? now.getMonth() : -1)}`)}
      ${card(r.months.map((x, i) => [x, i]).filter(([x, i]) => i <= last || x.n).reverse().map(([x, i]) => `<button class="row" data-act="month" data-y="${year}" data-m="${i}" ${x.n ? '' : 'disabled'}><span><b>${monthName(year, i)}</b><small>${x.n ? `${x.n} ${x.n === 1 ? 'rit' : 'ritten'} · ${C.km(x.meters)} km` : 'Geen ritten'}</small></span><em>${x.n ? C.euro(x.cents) : ''}</em>${x.n ? ico('next') : ''}</button>`).join(''))}`;
  },

  /** Eén maand, uitgesplitst per dag. */
  dagen() {
    const now = new Date();
    const legs = S.legs.filter((l) => { const d = new Date(l.start); return !l.deleted && d.getFullYear() === year && d.getMonth() === month; }).sort((a, b) => a.start.localeCompare(b.start));
    const n = new Date(year, month + 1, 0).getDate();
    const days = Array.from({ length: n }, (_, i) => legs.filter((l) => new Date(l.start).getDate() === i + 1));
    const tot = days.map((d) => C.totals(d, S.settings.rates));
    const today = year === now.getFullYear() && month === now.getMonth() ? now.getDate() - 1 : -1;
    const step = (k) => { const d = new Date(year, month + k, 1); return `<button class="round" data-act="month" data-step data-y="${d.getFullYear()}" data-m="${d.getMonth()}" aria-label="${monthName(d.getFullYear(), d.getMonth())}" ${d > now ? 'disabled' : ''}>${ico(k < 0 ? 'back' : 'next')}</button>`; };
    return `${head('Per dag', monthBack)}
      <div class="step">${step(-1)}<span>${monthName(year, month)} ${year}</span>${step(1)}</div>
      ${card(`${sum(C.totals(legs, S.settings.rates))}${bars(tot.map((x) => x.meters), today, true)}${axis(days.map((_, i) => (i % 7 === 0 ? i + 1 : '')), today)}`, 'daily')}
      ${days.map((d, i) => (d.length ? card(`<h2>${new Date(year, month, i + 1).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' }).replace(/^./, (c) => c.toUpperCase())}<em>${C.km(tot[i].meters)} km · ${C.euro(tot[i].cents)}</em></h2>${d.map((l) => legRow(l, false)).join('')}`) : '')).reverse().join('') || '<p class="empty">Geen ritten in deze maand.</p>'}`;
  },

  jaar() {
    const r = C.yearReport(S, year), todo = C.issues(S, year), nowM = year === new Date().getFullYear() ? new Date().getMonth() : -1;
    return `${head('Jaaroverzicht')}${yearPick()}
      ${card(`${sum(r.ib)}
        ${bars(r.months.map((x) => x.meters), nowM, true)}${axis([...'JFMAMJJASOND'], nowM)}`)}
      ${note(todo.length ? 'bell' : 'check', todo.length ? `<h2>Nog te doen</h2><ul>${todo.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '<h2>Alles staat goed</h2><p class="mute">Je kunt het jaar exporteren.</p>')}
      ${card(`<h2>Exporteren</h2><button class="main" data-act="out" data-v="ib">PDF maken</button><button class="alt" data-act="out" data-v="xlsx">Excel maken</button><small>Controleer de uitkomst voordat je hem in je aangifte gebruikt.</small>`)}`;
  },

  meer() {
    const y = new Date().getFullYear();
    const years = [...new Set([...Object.keys(S.settings.rates).map(Number), y, y + 1])].sort((a, b) => b - a);
    return `${head('Meer')}
      ${card(`<h2>Back-up</h2><p>Je ritten staan alleen op deze telefoon. ${S.lastBackup ? `Laatste back-up: ${day(S.lastBackup)}.` : 'Je hebt nog geen back-up.'}</p><button class="main" data-act="backup">Back-up maken</button><label class="alt file">Back-up of ritten inlezen<input type="file" data-restore accept=".json,application/json"></label>`)}
      ${card(`<h2>Bekende plekken</h2>${S.locations.filter((l) => !l.deleted).sort((a, b) => a.name.localeCompare(b.name)).map((l) => `<button class="row" data-act="loc" data-id="${l.id}">${badge(l.type)}<span><b>${esc(l.name)}</b><small>${C.TYPES[l.type]}${l.client && l.client !== l.name ? ` · ${esc(l.client)}` : ''}${C.hasPos(l) ? '' : l.lookup ? ' · nog niet op de kaart' : ' · wordt opgezocht'}</small></span></button>`).join('') || '<p>Na je eerste rit staan je plekken hier.</p>'}`)}
      ${card(`<h2>Kilometertarief</h2>${years.map((r) => field(String(r), `inputmode="decimal" data-rate="${r}" placeholder="Nog niet ingevuld"`, S.settings.rates[r] == null ? '' : C.rateText(S.settings.rates[r]).slice(2))).join('')}<small>Controleer het tarief van elk jaar zelf. Opgeslagen ritten houden het tarief van toen.</small>`)}
      ${card(`<h2>Starten met Siri of CarPlay</h2><p>Zeg in de auto “Hé Siri, start rit” en later “Hé Siri, stop rit”. Lees de ritten daarna hieronder in.</p><details><summary>Eenmalig instellen</summary><ol>
<li>Open op je iPhone de app Opdrachten en maak een opdracht met de naam <b>Start rit</b>.</li>
<li>Voeg toe: Huidige locatie ophalen.</li>
<li>Voeg toe: Tekst, met deze inhoud op één regel:<br><code>START;[huidige datum];[breedtegraad];[lengtegraad]</code><br>De woorden tussen haken zijn variabelen. Zet de datum op ISO 8601, met tijd. Breedte- en lengtegraad kies je bij de huidige locatie.</li>
<li>Voeg toe: Voeg toe aan tekstbestand, naar <code>ritten.txt</code>, op een nieuwe regel.</li>
<li>Dupliceer de opdracht, noem hem <b>Stop rit</b> en verander START in STOP.</li></ol></details><label class="alt file">Siri-ritten inlezen<input type="file" data-siri accept=".txt,text/plain"></label>`)}
      ${card(`<h2>Jouw gegevens</h2>${field('Naam', 'data-set="name"', S.settings.name)}${field('Bedrijf', 'data-set="company"', S.settings.company)}${field('Auto', 'data-set="car"', S.settings.car)}${field('Kenteken', 'data-set="plate"', S.settings.plate)}`)}
      <p class="foot">Voor adressen en afstanden gaan alleen je vertrek- en aankomstpunt naar OpenStreetMap en OSRM. Kaartgegevens © OpenStreetMap-bijdragers.</p>`;
  },

  plek() {
    const l = draft;
    return `${head('Plek', 'meer')}${card(`${field('Naam', 'data-d="name"', l.name)}<p>Wat voor plek is dit?</p><div class="chips">${Object.entries(C.TYPES).map(([t, n]) => `<button data-act="ltype" data-v="${t}" aria-pressed="${l.type === t}">${ico(t)}${n}</button>`).join('')}</div>
      ${l.type === 'EMPLOYER' ? '<small>Ritten tussen thuis en deze plek zijn privé en hoef je niet bij te houden. Rijd je vanaf hier naar een klant van je eigen bedrijf, dan is dat zakelijk.</small>' : ''}
      ${field('Klant', 'data-d="client" placeholder="Zelfde klant op meer adressen? Zelfde naam."', l.client)}${field('Herkennen binnen (meter)', 'inputmode="numeric" data-d="radius"', l.radius)}<small>${esc(l.address)}</small>${C.hasPos(l) ? '' : '<p class="mute">Deze plek wordt nog niet vanzelf herkend. Tik hieronder als je er nu bent.</p><button class="alt" data-act="locHere">Ik ben hier nu</button>'}`)}
      ${saveBar('saveLoc')}<p class="foot">Dit geldt voor nieuwe ritten. Opgeslagen ritten blijven zoals ze zijn.</p><button class="link danger" data-act="delLoc">Verwijderen</button>`;
  },
};
const yearPick = () => { const y = new Date().getFullYear(); return seg('year', { [y - 1]: y - 1, [y]: y }, year); };

function render() {
  const name = S.settings.setup ? view.name : 'setup';
  $('#view').innerHTML = V[name]();
  document.body.dataset.v = name;
  $('#tabs').innerHTML = ['setup', 'rit', 'plek'].includes(name) ? '' : Object.entries({ rijden: 'Rijden', ritten: 'Ritten', jaar: 'Jaar', meer: 'Meer' }).map(([k, t]) => `<button data-act="go" data-v="${k}" ${k === name ? 'aria-current="page"' : ''}>${ico(k)}${t}</button>`).join('');
  tick();
}
function tick() {
  const el = $('#clock');
  if (!el || !S.active) return;
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(S.active.start)) / 1000));
  el.textContent = `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

/* ---------- knoppen en velden ---------- */

const A = {
  go: (b) => { draft = null; go(b.dataset.v); },
  setupDone: () => { S.settings.setup = true; persist(); navigator.storage?.persist?.(); go('rijden'); },
  start: startTrip,
  stop: () => stopTrip(false),
  stopover: () => stopTrip(true),
  cancelTrip: () => { if (confirm('Deze rit stoppen en niet bewaren?')) { S.active = null; persist(); render(); } },
  forgot: () => forgotten(),
  gapAdd: (b) => forgotten(C.missingLegs(S).find((g) => g.id === b.dataset.id)),
  gapNo: (b) => { S.dismissed.push(b.dataset.id); persist(); render(); },
  leg: (b) => { const back = ['ritten', 'dagen'].includes(view.name) ? view.name : 'rijden'; openLeg(b.dataset.id); view.back = back; render(); },
  saveLeg: saveDraft,
  trash: trashDraft,
  again: refreshDistance,
  ib: (b) => { draft.ib = b.dataset.v; draft.manualClass = true; render(); },
  type: (b) => { const e = draft[b.dataset.v]; e.type = b.dataset.t; if (e.type === 'HOME' && !e.name) e.name = 'Thuis'; draft.manualClass = false; C.applySuggestion(draft, S.locations); render(); },
  async find(b) {
    const e = draft[b.dataset.v];
    if (!e.q?.trim()) return;
    b.textContent = '…';
    try { e.hits = await Net.findAddress(e.q.trim()); if (!e.hits.length) alert('Geen adres gevonden.'); } catch { alert('Zoeken lukt nu niet. Vul de afstand zelf in, of probeer het later.'); }
    render();
  },
  hit: (b) => { const e = draft[b.dataset.v], h = e.hits[b.dataset.i]; const n = {}; setPoint(n, { lat: h.lat, lon: h.lon }); n.address ||= h.label; draft[b.dataset.v] = n; endsChanged(); },
  async here(b) {
    b.textContent = 'Plek zoeken…';
    const d = draft, k = b.dataset.v;
    try { const n = {}; setPoint(n, await Net.getPosition()); if (!n.locId) n.address = await Net.addressOf(n) || ''; if (draft === d) { d[k] = n; endsChanged(); } } catch (e) { alert(e.message); render(); }
  },
  months: (b) => { year = Number(b.dataset.y); go('maanden'); },
  month: (b) => { if (!('step' in b.dataset)) monthBack = view.name; year = Number(b.dataset.y); month = Number(b.dataset.m); if (view.name === 'dagen') render(); else go('dagen'); },
  year: (b) => { year = Number(b.dataset.v); render(); },
  loc: (b) => { draft = { ...S.locations.find((l) => l.id === b.dataset.id) }; go('plek'); },
  ltype: (b) => { draft.type = b.dataset.v; render(); },
  saveLoc: () => {
    if (!draft.name.trim()) return alert('Vul een naam in.');
    draft.radius = Math.min(2000, Math.max(50, parseInt(draft.radius, 10) || 200));
    S.locations[S.locations.findIndex((l) => l.id === draft.id)] = draft;
    for (const l of S.legs) if (l.status === 'open' && !l.deleted) C.applySuggestion(l, S.locations);
    persist(); toast('Opgeslagen'); go('meer');
  },
  async locHere(b) {
    b.textContent = 'Plek zoeken…'; const d = draft;
    try { const p = await Net.getPosition(); if (draft === d) { d.lat = p.lat; d.lon = p.lon; d.checked = true; toast('Plek gevonden. Druk op OPSLAAN.'); } } catch (e) { alert(e.message); }
    render();
  },
  delLoc: () => {
    if (!confirm('Deze plek verwijderen? Je ritten blijven staan.')) return;
    const l = S.locations.find((x) => x.id === draft.id);
    // Naam in de ritten vastleggen, zodat oude overzichten leesbaar blijven.
    for (const leg of S.legs) for (const e of [leg.from, leg.to]) if (e.locId === l.id) { e.name = l.name; e.type = l.type; delete e.locId; }
    l.deleted = true; persist(); go('meer');
  },
  async out(b) {
    const v = b.dataset.v;
    try {
      if (v === 'xlsx') await Out.deliver(Out.buildXlsx(S, year), `Ritten-${year}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      else await Out.deliver(Out.buildPdf(S, year), `Kilometers-${year}.pdf`, 'application/pdf');
    } catch (e) { alert(`Exporteren is mislukt: ${e.message}`); }
  },
  async backup() {
    if (await Out.deliver(JSON.stringify(S), `Ritten-back-up-${isoDay(new Date())}.json`, 'application/json')) { S.lastBackup = new Date().toISOString(); await persist(); toast('Back-up gemaakt'); render(); }
  },
};

document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-act]');
  if (b && !b.disabled) A[b.dataset.act]?.(b);
});

document.addEventListener('input', (ev) => {
  const t = ev.target, d = t.dataset;
  if (d.set) S.settings[d.set] = t.value;
  else if (d.d) {
    draft[d.d] = t.value;
    if (d.d === 'client') draft.ownClient = true;
    if (d.d === 'purpose') draft.ownPurpose = true;
  } else if (d.q) draft[d.q].q = t.value;
  else if (d.name) draft[d.name].name = t.value;
  else if ('km' in d) { t.style.setProperty('--n', kmLen(t.value)); draft.kmText = t.value; draft.meters = C.parseKm(t.value); draft.distSource = t.value.trim() ? 'own' : null; }
});

document.addEventListener('change', async (ev) => {
  const t = ev.target, d = t.dataset;
  if (d.set) persist();
  else if (d.end) { t.blur(); pickPlace(d.end, loc(t.value)); }
  else if (d.rem) draft[d.rem].remember = t.checked;
  else if ('km' in d) renderSoon();
  else if ('date' in d || d.time) {
    const day0 = $('[data-date]').value, a = $('[data-time=start]').value, b = $('[data-time=end]').value;
    if (!day0) return;
    if (!a) { // tijd onbekend: alleen de dag verschuift
      const [y, m, dd] = day0.split('-').map(Number);
      for (const k of ['start', 'end']) { const x = new Date(draft[k]); x.setFullYear(y, m - 1, dd); draft[k] = x.toISOString(); }
      return;
    }
    draft.noTime = false;
    const s = new Date(`${day0}T${a}`), e = new Date(`${day0}T${b || a}`);
    if (e < s) e.setDate(e.getDate() + 1); // aankomst na middernacht
    draft.start = s.toISOString(); draft.end = e.toISOString();
  } else if (d.rate) {
    const v = C.parseNum(t.value, 10000);
    if (t.value.trim() && (v == null || v > 20000)) { alert('Vul een bedrag in, zoals 0,25.'); return render(); }
    if (v == null) delete S.settings.rates[d.rate]; else S.settings.rates[d.rate] = v;
    persist(); toast('Tarief opgeslagen');
  } else if ('restore' in d) {
    try {
      const o = JSON.parse(await t.files[0].text());
      if (o?.kind === 'ritten-import') {
        const r = C.mergeImport(S, o); await persist();
        alert(r.added ? `${r.added} ritten toegevoegd${r.skipped ? `, ${r.skipped} stonden er al in` : ''}. Wat je al had blijft staan.` : 'Deze ritten stonden er al in.');
        go('jaar'); enrich(); return;
      }
      if (!DB.validBackup(o)) throw new Error();
      if (confirm(`Deze back-up heeft ${o.legs.length} ritten. Alles wat nu in de app staat wordt vervangen. Doorgaan?`)) { S = { ...DB.empty(), ...o }; await persist(); toast('Back-up teruggezet'); }
    } catch { alert('Dit bestand hoort niet bij Ritten.'); }
    render();
  } else if ('siri' in d) {
    const r = C.parseSiriLog(await t.files[0].text(), S.siri);
    for (const p of r.pairs) { const l = newLeg({ start: p.start.at, end: p.stop.at, method: 'SIRI' }); setPoint(l.from, p.start); setPoint(l.to, p.stop); for (const e of [l.from, l.to]) { delete e.kind; delete e.at; delete e.key; } S.legs.push(C.applySuggestion(l, S.locations)); }
    S.siri.push(...r.used); await persist();
    alert(`${r.pairs.length} nieuwe ritten ingelezen.${r.errors.length ? ` ${r.errors.length} regels kon ik niet lezen.` : ''}`);
    go('rijden'); enrich();
  }
});
document.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.dataset?.q) { ev.preventDefault(); ev.target.blur(); A.find($(`[data-act=find][data-v=${ev.target.dataset.q}]`)); } });

/** Scherm ging op slot voordat de plek bekend was? Alsnog proberen als het kort geleden is. */
async function retryPosition() {
  if (busy) return;
  const fresh = (iso) => Date.now() - Date.parse(iso) < 3 * 60000;
  const a = S.active, l = S.legs.at(-1);
  if (a && !C.hasPos(a.from) && fresh(a.start)) { await locate((p) => setPoint(a.from, p)); render(); }
  else if (l && l.status === 'open' && !l.deleted && l.end && l.method === 'BUTTON' && !l.late && !C.hasPos(l.to) && fresh(l.end)) { await locate((p) => setPoint(l.to, p)); C.applySuggestion(l, S.locations); persist(); if (draft?.id === l.id) openLeg(l.id); else render(); }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S) { tick(); retryPosition(); enrich(); } });
addEventListener('online', () => S && enrich());
setInterval(tick, 1000);

try {
  S = await DB.load();
  render();
  enrich();
} catch (e) {
  $('#view').innerHTML = `<section class="card warn"><h2>De app kan zijn gegevens niet openen</h2><p>${esc(e.message)}. Open hem niet in een privévenster en sluit de app een keer helemaal af.</p></section>`;
}
if ('serviceWorker' in navigator) {
  const had = navigator.serviceWorker.controller;
  // Nieuwe versie binnen: verversen, maar nooit midden in het invullen.
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !draft && !busy) chain.then(() => location.reload()); });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
