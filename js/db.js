// Alles staat in IndexedDB op dit toestel. Er is geen server.
const NAME = 'ritten', STORE = 'kv';
let dbp;
const open = () => (dbp ??= new Promise((ok, no) => {
  const r = indexedDB.open(NAME, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE);
  r.onsuccess = () => {
    r.result.onclose = () => { dbp = null; };
    ok(r.result);
  };
  r.onerror = () => { dbp = null; no(r.error); };
}));

export const empty = () => ({
  v: 1,
  settings: { name: '', company: '', car: '', plate: '', rates: { 2025: 2300, 2026: 2500 }, setup: false },
  locations: [], legs: [], active: null, expenses: [], odo: {}, dismissed: [], siri: [], lastBackup: null, created: new Date().toISOString(),
});

export async function load() {
  const db = await open();
  const v = await new Promise((ok, no) => {
    const r = db.transaction(STORE).objectStore(STORE).get('state');
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  return v ? { ...empty(), ...v } : empty();
}

export async function save(state) {
  const db = await open();
  await new Promise((ok, no) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(JSON.parse(JSON.stringify(state)), 'state');
    tx.oncomplete = ok; tx.onerror = () => no(tx.error); tx.onabort = () => no(tx.error);
  });
}

export function validBackup(o) {
  return !!o && o.v === 1 && ['locations', 'legs', 'expenses'].every((k) => Array.isArray(o[k])) && !!o.settings?.rates;
}
