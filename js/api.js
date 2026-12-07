// api.js — talks to free OpenStreetMap services.
//  - Nominatim: turns an address into map coordinates (and back)
//  - OSRM:      finds the driving route and distance
//  - Overpass:  finds nearby tow companies, garages and gas stations
//
// Safety rules used here:
//  1. Every request has a timeout, so the page never hangs.
//  2. Nominatim allows max 1 request per second, so we queue requests.
//  3. We never trust the data that comes back: we check types and
//     keep only the fields we need (the page shows them with textContent).

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const OSRM = 'https://router.project-osrm.org';
// The free Overpass servers are often busy (errors 429/502/504) or broken,
// so we try them one after another, fastest first.
// (Every server here must also be listed in connect-src in index.html and _headers.)
const OVERPASS_SERVERS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const TIMEOUT_MS = 15000;

async function getJson(url, options = {}) {
  const { timeoutMs = TIMEOUT_MS, ...fetchOptions } = options;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...fetchOptions,
      signal: ctrl.signal,
      credentials: 'omit',          // never send cookies to other sites
      referrerPolicy: 'strict-origin-when-cross-origin', // OSM services ask apps to identify themselves
      headers: { Accept: 'application/json', ...(fetchOptions.headers || {}) },
    });
    if (res.status === 429) throw new Error('The map service is busy. Please wait a few seconds and try again.');
    if (!res.ok) throw new Error(`The map service answered with an error (${res.status}).`);
    // Some servers answer "200 OK" with an HTML error page. Treat that as a failure.
    const text = await res.text();
    try { return JSON.parse(text); } catch { throw new Error('The map service sent back a broken answer.'); }
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('The map service took too long to answer. Please try again.');
    if (err instanceof TypeError) throw new Error('Could not reach the map service. Check your internet connection.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Send an Overpass query, trying each server until one answers properly.
// The server that worked last time is tried first.
let goodServer = 0;
async function overpass(query) {
  let lastErr = null;
  for (let i = 0; i < OVERPASS_SERVERS.length; i++) {
    const idx = (goodServer + i) % OVERPASS_SERVERS.length;
    try {
      const data = await getJson(OVERPASS_SERVERS[idx], {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: query }),
        timeoutMs: 30000,
      });
      if (!data || !Array.isArray(data.elements)) throw new Error('The map service sent back a broken answer.');
      goodServer = idx;
      return data;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`All nearby-places servers are busy right now. ${lastErr ? `(${lastErr.message})` : ''}`.trim());
}

// "tow" or "towing" as a whole word (so "Town" and "Tower" do not count), or French "remorquage".
const TOW_NAME = /(^|[^a-z])tow(ing)?([^a-z]|$)|remorquage/i;

// --- 1 request per second queue for Nominatim ---------------------------
let lastNominatim = 0;
let queue = Promise.resolve();
function nominatim(path, params) {
  const run = async () => {
    const wait = lastNominatim + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastNominatim = Date.now();
    const qs = new URLSearchParams({ format: 'jsonv2', ...params });
    return getJson(`${NOMINATIM}/${path}?${qs}`);
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

const isLat = (n) => Number.isFinite(n) && n >= -90 && n <= 90;
const isLon = (n) => Number.isFinite(n) && n >= -180 && n <= 180;
const cleanText = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Search for an address in Canada. Returns up to 5 places. */
export async function searchAddress(query) {
  const q = cleanText(String(query).trim(), 200);
  if (q.length < 3) throw new Error('Please type at least 3 characters.');
  const data = await nominatim('search', { q, countrycodes: 'ca', limit: '5', addressdetails: '0' });
  if (!Array.isArray(data)) return [];
  return data
    .map((d) => ({ label: cleanText(d.display_name), lat: Number(d.lat), lon: Number(d.lon) }))
    .filter((p) => p.label && isLat(p.lat) && isLon(p.lon));
}

/** Turn coordinates into a readable address. */
export async function reverseGeocode(lat, lon) {
  if (!isLat(lat) || !isLon(lon)) throw new Error('Invalid location.');
  const d = await nominatim('reverse', { lat: String(lat), lon: String(lon), zoom: '17' });
  return cleanText(d && d.display_name) || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

/** Driving route between two points. Returns km, minutes and the line to draw. */
export async function getRoute(from, to) {
  for (const p of [from, to]) if (!isLat(p.lat) || !isLon(p.lon)) throw new Error('Invalid location.');
  const coords = `${from.lon},${from.lat};${to.lon},${to.lat}`;
  const data = await getJson(`${OSRM}/route/v1/driving/${coords}?overview=full&geometries=geojson`);
  const r = data && Array.isArray(data.routes) ? data.routes[0] : null;
  if (!r || !Number.isFinite(r.distance)) throw new Error('No driving route found between these places.');
  const line = (r.geometry && Array.isArray(r.geometry.coordinates) ? r.geometry.coordinates : [])
    .filter((c) => Array.isArray(c) && isLon(c[0]) && isLat(c[1]))
    .map((c) => [c[1], c[0]]);
  return { km: r.distance / 1000, minutes: Math.round(r.duration / 60), line };
}

/** Straight-line distance in km (used if the route service is down). */
export function straightKm(a, b) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Tow companies, garages and gas stations from Overpass (OpenStreetMap tags).
// We only search by tag here: searching every name for "tow" overloads the
// free servers (they answer 502/504). Name search is done by nominatimTow().
async function overpassPlaces(lat, lon, r) {
  const a = `(around:${r},${lat.toFixed(6)},${lon.toFixed(6)})`;
  const query = `[out:json][timeout:25];(
    nwr["service:vehicle:towing"="yes"]${a};
    nwr["shop"="car_repair"]${a};
    nwr["amenity"="fuel"]${a};
  );out center 120;`;
  const data = await overpass(query);
  const out = [];
  for (const el of data.elements) {
    const t = el.tags || {};
    const pLat = Number(el.lat ?? el.center?.lat), pLon = Number(el.lon ?? el.center?.lon);
    if (!isLat(pLat) || !isLon(pLon)) continue;
    const name = cleanText(t.name || t.brand, 120);
    const isTow = t['service:vehicle:towing'] === 'yes' || TOW_NAME.test(name);
    const type = isTow ? 'tow' : t.shop === 'car_repair' ? 'repair' : t.amenity === 'fuel' ? 'fuel' : null;
    if (!type) continue;
    out.push({
      type, name, lat: pLat, lon: pLon,
      phone: cleanText(t.phone || t['contact:phone'], 40),
      website: cleanText(t.website || t['contact:website'], 300),
      street: cleanText([t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), 120),
    });
  }
  return out;
}

// Second source just for tow companies: Nominatim name search inside a box.
// It finds businesses that are on the map but not tagged as towing services.
async function nominatimTow(lat, lon, radiusKm) {
  const dLat = radiusKm / 111;
  const dLon = radiusKm / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const viewbox = [lon - dLon, lat + dLat, lon + dLon, lat - dLat].map((n) => n.toFixed(5)).join(',');
  const out = [];
  for (const q of ['towing', 'remorquage']) {
    const data = await nominatim('search', { q, viewbox, bounded: '1', limit: '30', countrycodes: 'ca', extratags: '1', addressdetails: '1' });
    if (!Array.isArray(data)) continue;
    for (const d of data) {
      const pLat = Number(d.lat), pLon = Number(d.lon);
      const name = cleanText(d.name, 120);
      if (!isLat(pLat) || !isLon(pLon) || !TOW_NAME.test(name)) continue;
      const x = (d.extratags && typeof d.extratags === 'object') ? d.extratags : {};
      const ad = (d.address && typeof d.address === 'object') ? d.address : {};
      out.push({
        type: 'tow', name, lat: pLat, lon: pLon,
        phone: cleanText(x.phone || x['contact:phone'], 40),
        website: cleanText(x.website || x['contact:website'], 300),
        street: cleanText([ad.house_number, ad.road].filter(Boolean).join(' '), 120),
      });
    }
  }
  return out;
}

/**
 * Nearby tow companies, repair garages and gas stations.
 * Uses two sources at once. If one fails, results from the other are still shown.
 * Returns { places, warning } — warning is a message when a source failed.
 */
export async function findNearby(lat, lon, radiusKm = 10) {
  if (!isLat(lat) || !isLon(lon)) throw new Error('Invalid location.');
  const km = Math.min(25, Math.max(1, radiusKm));
  const [ov, nm] = await Promise.allSettled([overpassPlaces(lat, lon, Math.round(km * 1000)), nominatimTow(lat, lon, km)]);
  if (ov.status === 'rejected' && nm.status === 'rejected') throw ov.reason;

  const seen = new Set();
  const places = [];
  for (const p of [...(ov.value || []), ...(nm.value || [])]) {
    const dist = straightKm({ lat, lon }, p);
    if (dist > km) continue; // the Nominatim box has corners outside the circle
    // Same place from both sources: same type and name, within about 100 m.
    const key = `${p.type}:${p.name.toLowerCase()}:${p.lat.toFixed(3)}:${p.lon.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    places.push({
      ...p,
      name: p.name || (p.type === 'fuel' ? 'Gas station' : p.type === 'repair' ? 'Auto repair' : 'Towing service'),
      km: dist,
    });
  }
  const warning = ov.status === 'rejected'
    ? 'Garages and gas stations could not load (servers busy). Showing tow companies only — try again in a minute.'
    : '';
  return { places: places.sort((x, y) => x.km - y.km), warning };
}

/** A Google Maps search link for tow trucks near a point (more listings than OpenStreetMap). */
export function towSearchLink(lat, lon) {
  if (!isLat(lat) || !isLon(lon)) return null;
  return `https://www.google.com/maps/search/tow+truck/@${lat.toFixed(5)},${lon.toFixed(5)},13z`;
}
