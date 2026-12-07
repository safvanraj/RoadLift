// app.js — connects the page, the map and the price calculator.
//
// SECURITY NOTE: text that comes from outside (addresses, business names,
// phone numbers) is ALWAYS put on the page with textContent, never innerHTML.
// That way, even if a place name contains <script>, it shows as plain text.

import { REGIONS, VEHICLES, TIMING, EXTRAS, LIMITS, estimate, clampNumber, pick } from './pricing.js';
import { searchAddress, reverseGeocode, getRoute, straightKm, findNearby, towSearchLink } from './api.js';

const $ = (id) => document.getElementById(id);
const money = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 });
const STORE_KEY = 'roadlift.form.v1';

const state = { pickup: null, dropoff: null, places: [], filter: 'all', routeToken: 0, nearbyToken: 0, searchedAt: null, warning: '' };

// ---------- small helpers ----------
function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}
function setStatus(id, msg, kind = '') {
  const s = $(id);
  s.textContent = msg;
  s.className = `status ${kind}`.trim();
}
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}
function fillSelect(select, options) {
  for (const [key, o] of Object.entries(options)) select.append(el('option', { value: key }, o.name));
}
// Only allow normal web links (blocks "javascript:" links and other tricks).
function safeUrl(raw) {
  try {
    const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch { return null; }
}
// Phone links: keep only digits and a leading +.
function safeTel(raw) {
  const first = raw.split(/[;,]/)[0];
  const digits = first.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
  return digits.replace(/\D/g, '').length >= 7 ? digits : null;
}

// ---------- form set-up ----------
fillSelect($('region'), REGIONS);
fillSelect($('vehicle'), VEHICLES);
fillSelect($('timing'), TIMING);
for (const [key, x] of Object.entries(EXTRAS)) {
  const label = el('label', { class: 'check' });
  const box = el('input', { type: 'checkbox', name: 'extras', value: key });
  label.append(box, document.createTextNode(`${x.name} (${money.format(x.price[0])}–${money.format(x.price[1])})`));
  $('extras').append(label);
}

// Guess "when" from the current day and time.
(function guessTiming() {
  const now = new Date();
  const day = now.getDay(), hour = now.getHours();
  $('timing').value = day === 0 || day === 6 ? 'weekend' : hour < 8 || hour >= 18 ? 'night' : 'day';
})();

// Remember the user's choices on this browser only (not their locations).
function loadSaved() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (!s || typeof s !== 'object') return;
    if (pick(REGIONS, s.region, null)) $('region').value = s.region;
    if (pick(VEHICLES, s.vehicle, null)) $('vehicle').value = s.vehicle;
  } catch { /* storage blocked or bad data: ignore */ }
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ region: $('region').value, vehicle: $('vehicle').value })); } catch { /* ignore */ }
}
loadSaved();

function readForm() {
  const distanceInput = $('distance'), storageInput = $('storage');
  const km = Number(distanceInput.value);
  const days = Number(storageInput.value);
  distanceInput.setAttribute('aria-invalid', String(!(km >= 0 && km <= LIMITS.maxKm)));
  storageInput.setAttribute('aria-invalid', String(!(Number.isInteger(days) && days >= 0 && days <= LIMITS.maxStorageDays)));
  return {
    region: $('region').value,
    vehicle: $('vehicle').value,
    timing: $('timing').value,
    distanceKm: clampNumber(km, 0, LIMITS.maxKm),
    storageDays: clampNumber(days, 0, LIMITS.maxStorageDays),
    extras: [...document.querySelectorAll('input[name="extras"]:checked')].map((b) => b.value),
  };
}

// ---------- price ----------
let lastEstimate = null;
function render() {
  const r = estimate(readForm());
  lastEstimate = r;
  $('price').textContent = `${money.format(r.total.low)} – ${money.format(r.total.high)}`;
  $('mini-price').textContent = $('price').textContent;
  const body = $('lines');
  body.replaceChildren(...r.lines.map((l) => {
    const tr = el('tr');
    tr.append(el('td', {}, l.label), el('td', {}, money.format(l.low)), el('td', {}, money.format(l.high)));
    return tr;
  }));
  const row = (label, v) => { const tr = el('tr'); tr.append(el('td', {}, label), el('td', {}, money.format(v.low)), el('td', {}, money.format(v.high))); return tr; };
  $('totals').replaceChildren(row('Subtotal', r.subtotal), row(r.tax.label, r.tax), row('Total', r.total));
  save();
}
$('form').addEventListener('input', render);
$('form').addEventListener('change', render);
$('form').addEventListener('submit', (e) => e.preventDefault());

// ---------- map ----------
let map = null, routeLine = null;
const markers = { pickup: null, dropoff: null };
let poiLayer = null;
const poiMarkers = new Map();

if (window.L) {
  map = L.map('map', { scrollWheelZoom: false }).setView([43.6532, -79.3832], 11); // Toronto
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  poiLayer = L.layerGroup().addTo(map);
  map.on('focus', () => map.scrollWheelZoom.enable());
  map.on('blur', () => map.scrollWheelZoom.disable());
} else {
  setStatus('places-status', 'The map could not load. The calculator still works.', 'err');
}

const pinIcon = (letter, cls) => window.L && L.divIcon({
  className: '', iconSize: [30, 30], iconAnchor: [15, 36], popupAnchor: [0, -32],
  html: `<div class="pin ${cls}"><span>${letter}</span></div>`, // fixed text only, no user data
});

function setPlace(role, place) {
  state[role] = place;
  $(role).value = place.label;
  $(`${role}-results`).hidden = true;
  setStatus(`${role}-status`, '✓ Location set', 'ok');
  if (map) {
    if (markers[role]) markers[role].remove();
    const icon = role === 'pickup' ? pinIcon('A', 'pin-a') : pinIcon('B', 'pin-b');
    markers[role] = L.marker([place.lat, place.lon], { icon, keyboard: true, title: role === 'pickup' ? 'Pick-up' : 'Drop-off' }).addTo(map);
  }
  if (role === 'pickup') loadNearby(place.lat, place.lon);
  updateRoute();
}

async function updateRoute() {
  const { pickup, dropoff } = state;
  if (routeLine) { routeLine.remove(); routeLine = null; }
  if (!pickup || !dropoff) {
    if (map && (pickup || dropoff)) map.setView([(pickup || dropoff).lat, (pickup || dropoff).lon], 13);
    return;
  }
  const token = ++state.routeToken;
  $('trip').textContent = 'Finding the driving route…';
  try {
    const r = await getRoute(pickup, dropoff);
    if (token !== state.routeToken) return; // a newer request started
    $('distance').value = r.km.toFixed(1);
    $('trip').textContent = `${r.km.toFixed(1)} km by road · about ${r.minutes} min`;
    if (map && r.line.length) {
      routeLine = L.polyline(r.line, { color: '#ff5a1f', weight: 6, opacity: 0.9 }).addTo(map);
      map.fitBounds(routeLine.getBounds(), { padding: [40, 40] });
    }
  } catch (err) {
    if (token !== state.routeToken) return;
    // Fallback: straight-line distance × 1.3 is a rough road distance.
    const km = straightKm(pickup, dropoff) * 1.3;
    $('distance').value = km.toFixed(1);
    $('trip').textContent = `About ${km.toFixed(1)} km (rough guess — ${err.message})`;
    if (map) map.fitBounds(L.latLngBounds([[pickup.lat, pickup.lon], [dropoff.lat, dropoff.lon]]), { padding: [40, 40] });
  }
  render();
}

// ---------- address search ----------
async function runSearch(role) {
  const input = $(role);
  const list = $(`${role}-results`);
  const button = document.querySelector(`[data-search="${role}"]`);
  setStatus(`${role}-status`, 'Searching…');
  button.disabled = true;
  try {
    const found = await searchAddress(input.value);
    list.replaceChildren();
    if (!found.length) { list.hidden = true; setStatus(`${role}-status`, 'No places found. Try adding the city name.', 'err'); return; }
    for (const p of found) {
      const li = el('li');
      const b = el('button', { type: 'button' }, p.label);
      b.addEventListener('click', () => setPlace(role, p));
      li.append(b);
      list.append(li);
    }
    list.hidden = false;
    setStatus(`${role}-status`, `${found.length} match${found.length > 1 ? 'es' : ''} — pick one.`);
    list.querySelector('button').focus();
  } catch (err) {
    list.hidden = true;
    setStatus(`${role}-status`, err.message, 'err');
  } finally {
    button.disabled = false;
  }
}
for (const role of ['pickup', 'dropoff']) {
  document.querySelector(`[data-search="${role}"]`).addEventListener('click', () => runSearch(role));
  $(role).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(role); } });
  $(role).addEventListener('input', () => { state[role] = null; setStatus(`${role}-status`, ''); });
}

$('locate').addEventListener('click', () => {
  if (!('geolocation' in navigator) || !window.isSecureContext) {
    setStatus('pickup-status', 'Location is not available here. Please type the address.', 'err');
    return;
  }
  setStatus('pickup-status', 'Finding your location…');
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const lat = pos.coords.latitude, lon = pos.coords.longitude;
    let label = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    try { label = await reverseGeocode(lat, lon); } catch { /* keep coordinates */ }
    setPlace('pickup', { lat, lon, label });
  }, () => setStatus('pickup-status', 'Could not get your location. Please allow location access or type the address.', 'err'),
  { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
});

// ---------- nearby places ----------
const TYPE_NAME = { tow: 'Towing', repair: 'Repair', fuel: 'Gas' };

// Link to more tow companies (Google Maps lists many that OpenStreetMap does not).
function showMoreLink(lat, lon) {
  const box = $('more-tow');
  const href = towSearchLink(lat, lon);
  if (!href) { box.hidden = true; return; }
  box.replaceChildren(
    document.createTextNode('Not enough tow companies? '),
    el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, 'Search tow trucks near here on Google Maps'),
  );
  box.hidden = false;
}

async function loadNearby(lat, lon) {
  const token = ++state.nearbyToken;
  const btn = $('search-area');
  btn.disabled = true;
  state.searchedAt = { lat, lon };
  showMoreLink(lat, lon);
  setStatus('places-status', 'Looking for places nearby… (this can take up to a minute)');
  try {
    const { places, warning } = await findNearby(lat, lon, Number($('radius').value));
    if (token !== state.nearbyToken) return;
    state.places = places;
    state.warning = warning;
    drawPlaces();
  } catch (err) {
    if (token === state.nearbyToken) setStatus('places-status', `${err.message} Press "Search this area" to try again.`, 'err');
  } finally {
    if (token === state.nearbyToken) btn.disabled = false;
  }
}

function setFilter(filter) {
  state.filter = filter;
  document.querySelectorAll('.chip').forEach((c) => {
    const on = c.dataset.filter === filter;
    c.classList.toggle('on', on);
    c.setAttribute('aria-pressed', String(on));
  });
  drawPlaces();
}

function placeCard(p) {
  const li = el('li', { 'data-key': `${p.lat},${p.lon}` });
  const top = el('div', { class: 'p-top' });
  const name = el('button', { type: 'button', class: 'p-name' }, p.name);
  name.addEventListener('click', () => focusPlace(p));
  top.append(name, el('span', { class: 'p-km' }, `${p.km.toFixed(1)} km`));
  const meta = el('p', { class: 'p-meta' });
  meta.append(el('span', { class: `tag ${p.type}` }, TYPE_NAME[p.type]), document.createTextNode(p.street || 'Address not listed'));
  const links = el('div', { class: 'p-links' });
  const tel = p.phone && safeTel(p.phone);
  if (tel) links.append(el('a', { href: `tel:${tel}` }, `Call ${p.phone}`));
  const web = p.website && safeUrl(p.website);
  if (web) links.append(el('a', { href: web, target: '_blank', rel: 'noopener noreferrer nofollow' }, 'Website'));
  const from = state.pickup ? `${state.pickup.lat},${state.pickup.lon}` : '';
  links.append(el('a', { href: `https://www.openstreetmap.org/directions?route=${encodeURIComponent(from)};${encodeURIComponent(`${p.lat},${p.lon}`)}`, target: '_blank', rel: 'noopener noreferrer' }, 'Directions'));
  li.append(top, meta, links);
  return li;
}

function drawPlaces() {
  const shown = state.places.filter((p) => state.filter === 'all' || p.type === state.filter);
  $('plist').replaceChildren(...shown.slice(0, 40).map(placeCard));
  if (!state.searchedAt) return; // no search yet: keep the "No search yet" message
  const towCount = state.places.filter((p) => p.type === 'tow').length;
  let msg = shown.length
    ? `${shown.length} place${shown.length > 1 ? 's' : ''} found${state.filter === 'all' ? ` (${towCount} towing)` : ''}. Closest first.`
    : state.filter === 'tow'
      ? 'No tow companies are listed on OpenStreetMap here. Try a bigger radius, or use the Google Maps link below.'
      : 'Nothing found for this filter. Try a bigger radius.';
  if (state.warning) msg += ` ${state.warning}`;
  setStatus('places-status', msg, state.warning ? 'err' : '');
  if (!poiLayer) return;
  poiLayer.clearLayers();
  poiMarkers.clear();
  for (const p of shown.slice(0, 40)) {
    const icon = L.divIcon({ className: '', iconSize: [14, 14], html: `<div class="poi ${p.type}"></div>` });
    const popup = el('div');
    popup.append(el('strong', {}, p.name), el('br'), document.createTextNode(`${TYPE_NAME[p.type]} · ${p.km.toFixed(1)} km`));
    const m = L.marker([p.lat, p.lon], { icon, title: p.name }).bindPopup(popup).addTo(poiLayer);
    poiMarkers.set(`${p.lat},${p.lon}`, m);
  }
}

function focusPlace(p) {
  const m = poiMarkers.get(`${p.lat},${p.lon}`);
  if (map && m) { map.setView([p.lat, p.lon], 15); m.openPopup(); }
  document.querySelectorAll('.plist li').forEach((li) => li.classList.toggle('hl', li.dataset.key === `${p.lat},${p.lon}`));
}

document.querySelectorAll('.chip').forEach((chip) => chip.addEventListener('click', () => setFilter(chip.dataset.filter)));
$('search-area').addEventListener('click', () => {
  const c = map ? map.getCenter() : state.pickup;
  if (c) loadNearby(c.lat, c.lng ?? c.lon);
});

// "Find tow companies" button: show only tow companies, and search if needed.
$('find-tow').addEventListener('click', () => {
  setFilter('tow');
  const here = state.pickup || (map && { lat: map.getCenter().lat, lon: map.getCenter().lng });
  const s = state.searchedAt;
  const alreadyHere = s && here && straightKm(s, here) < 0.5;
  if (!here || alreadyHere) return;
  loadNearby(here.lat, here.lon);
  if (!state.pickup) setStatus('places-status', 'Tip: set a pick-up location above to search around your car. Searching the map area for now…');
});
$('radius').addEventListener('change', () => { if (state.pickup) loadNearby(state.pickup.lat, state.pickup.lon); });

// ---------- buttons ----------
$('copy').addEventListener('click', async () => {
  if (!lastEstimate) return;
  const r = lastEstimate;
  const text = [
    'RoadLift tow estimate (sample rates, not a quote)',
    state.pickup ? `From: ${state.pickup.label}` : '',
    state.dropoff ? `To: ${state.dropoff.label}` : '',
    ...r.lines.map((l) => `${l.label}: ${money.format(l.low)} – ${money.format(l.high)}`),
    `${r.tax.label}: ${money.format(r.tax.low)} – ${money.format(r.tax.high)}`,
    `TOTAL: ${money.format(r.total.low)} – ${money.format(r.total.high)}`,
  ].filter(Boolean).join('\n');
  try { await navigator.clipboard.writeText(text); toast('Estimate copied'); }
  catch { toast('Copy is not allowed in this browser'); }
});

$('reset').addEventListener('click', () => {
  for (const role of ['pickup', 'dropoff']) {
    state[role] = null;
    $(role).value = '';
    $(`${role}-results`).hidden = true;
    setStatus(`${role}-status`, '');
    if (markers[role]) { markers[role].remove(); markers[role] = null; }
  }
  if (routeLine) { routeLine.remove(); routeLine = null; }
  $('distance').value = '15';
  $('storage').value = '0';
  document.querySelectorAll('input[name="extras"]').forEach((b) => { b.checked = false; });
  $('trip').textContent = 'Add a pick-up and drop-off to see the route.';
  render();
});

render();
