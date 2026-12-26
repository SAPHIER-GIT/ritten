// Positie, adressen en rijafstand. Alleen coördinaten (of een ingetypt adres) verlaten het toestel.
export function getPosition(timeout = 20000) {
  return new Promise((ok, no) => {
    if (!navigator.geolocation) return no(new Error('Deze browser geeft geen locatie door.'));
    navigator.geolocation.getCurrentPosition(
      (p) => ok({ lat: p.coords.latitude, lon: p.coords.longitude, acc: Math.round(p.coords.accuracy) }),
      (e) => no(new Error(e.code === 1
        ? 'Geen toegang tot je locatie. Zet die aan via Instellingen > Privacy en beveiliging > Locatievoorzieningen > Safari-websites.'
        : 'Je locatie is niet gevonden.')),
      { enableHighAccuracy: true, timeout, maximumAge: 0 });
  });
}

async function json(url) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 12000);
  try {
    const r = await fetch(url, { signal: c.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

const ROUTERS = ['https://router.project-osrm.org', 'https://routing.openstreetmap.de/routed-car'];
/** Rijafstand over de weg in meters, of null als dat nu niet lukt. */
export async function routeMeters(a, b) {
  for (const base of ROUTERS) {
    try {
      const d = await json(`${base}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`);
      const m = d.routes?.[0]?.distance;
      if (Number.isFinite(m)) return Math.round(m);
    } catch { /* volgende proberen */ }
  }
  return null;
}

const NOM = 'https://nominatim.openstreetmap.org';
const label = (r) => {
  const a = r.address || {};
  const street = [a.road || a.pedestrian || r.name, a.house_number].filter(Boolean).join(' ');
  const place = a.city || a.town || a.village || a.hamlet || a.municipality;
  return [street, place].filter(Boolean).join(', ') || r.display_name || '';
};
export async function addressOf(p) {
  try {
    return label(await json(`${NOM}/reverse?format=jsonv2&accept-language=nl&lat=${p.lat}&lon=${p.lon}`)) || null;
  } catch { return null; }
}
/** Alleen een treffer met het juiste huisnummer telt; een straat alleen kan kilometers schelen. */
export async function exactAddress(address) {
  const nr = address.match(/\b(\d+)\s*[A-Z]?(?:[-/][A-Z])?\s+\D+$/i)?.[1];
  const r = await json(`${NOM}/search?format=jsonv2&addressdetails=1&limit=3&countrycodes=nl,be&q=${encodeURIComponent(address)}`);
  const hit = r.find((x) => nr && parseInt(x.address?.house_number, 10) === Number(nr));
  return hit ? { lat: Number(hit.lat), lon: Number(hit.lon) } : null;
}
export async function findAddress(q) {
  const r = await json(`${NOM}/search?format=jsonv2&addressdetails=1&accept-language=nl&limit=5&countrycodes=nl,be,de&q=${encodeURIComponent(q)}`);
  return r.map((x) => ({ label: label(x) || x.display_name, lat: Number(x.lat), lon: Number(x.lon) }));
}
