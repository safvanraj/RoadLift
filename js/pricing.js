// pricing.js — the towing cost math.
// This file has NO web/DOM code, so it is easy to test on its own.
//
// IMPORTANT: the numbers below are SAMPLE estimates for learning.
// Before going live, replace them with real rates from tow companies
// or from your province's published maximum rate schedule
// (Ontario: Ontario.ca/TowStorageRates).

export const REGIONS = {
  gta:   { name: 'Greater Toronto Area',  base: [100, 150], perKm: [4.0, 7.0], tax: 0.13,    taxName: 'HST 13%' },
  on:    { name: 'Ontario (other areas)', base: [85, 135],  perKm: [3.0, 5.0], tax: 0.13,    taxName: 'HST 13%' },
  qc:    { name: 'Quebec',                base: [85, 130],  perKm: [2.5, 4.5], tax: 0.14975, taxName: 'GST + QST 14.975%' },
  bc:    { name: 'British Columbia',      base: [90, 140],  perKm: [3.0, 5.0], tax: 0.12,    taxName: 'GST + PST 12%' },
  ab:    { name: 'Alberta',               base: [80, 130],  perKm: [2.5, 4.5], tax: 0.05,    taxName: 'GST 5%' },
  other: { name: 'Other province',        base: [75, 150],  perKm: [2.0, 5.0], tax: 0.13,    taxName: 'Tax (approx. 13%)' },
};

// Bigger vehicles need bigger trucks, so they cost more.
export const VEHICLES = {
  car:   { name: 'Car / sedan',          factor: 1.0 },
  suv:   { name: 'SUV / minivan',        factor: 1.15 },
  truck: { name: 'Pickup truck',         factor: 1.25 },
  moto:  { name: 'Motorcycle',           factor: 0.9 },
  heavy: { name: 'Heavy-duty (RV, box truck)', factor: 2.5 },
};

// Extra % added for night, weekend or holiday calls.
export const TIMING = {
  day:     { name: 'Weekday, business hours', surcharge: 0 },
  night:   { name: 'Evening / overnight',     surcharge: 0.25 },
  weekend: { name: 'Weekend',                 surcharge: 0.20 },
  holiday: { name: 'Statutory holiday',       surcharge: 0.35 },
};

export const EXTRAS = {
  winch:   { name: 'Winching (stuck in ditch, mud or snow)', price: [75, 150] },
  flatbed: { name: 'Flatbed required (AWD, EV, low car)',    price: [30, 60] },
};

export const STORAGE_PER_DAY = [40, 75];
export const LIMITS = { maxKm: 1000, maxStorageDays: 30 };

const round2 = (n) => Math.round(n * 100) / 100;

// Safe lookup: only the table's OWN keys count (blocks tricks like "__proto__").
export const pick = (table, key, fallback) => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : fallback);

// Turn any input into a safe number inside [min, max].
export function clampNumber(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/**
 * Work out a low–high price range.
 * @param {object} input
 * @param {string} input.region   key of REGIONS
 * @param {string} input.vehicle  key of VEHICLES
 * @param {string} input.timing   key of TIMING
 * @param {number} input.distanceKm
 * @param {string[]} input.extras keys of EXTRAS
 * @param {number} input.storageDays
 */
export function estimate(input) {
  // Only accept keys we know. Anything else falls back to a safe default.
  const region  = pick(REGIONS, input.region, REGIONS.other);
  const vehicle = pick(VEHICLES, input.vehicle, VEHICLES.car);
  const timing  = pick(TIMING, input.timing, TIMING.day);
  const km      = clampNumber(input.distanceKm, 0, LIMITS.maxKm);
  const days    = Math.floor(clampNumber(input.storageDays, 0, LIMITS.maxStorageDays));
  const extras  = (Array.isArray(input.extras) ? input.extras : []).filter((k, i, all) => pick(EXTRAS, k, null) && all.indexOf(k) === i);

  const lines = [];
  const add = (label, low, high) => lines.push({ label, low: round2(low), high: round2(high) });

  add('Hook-up (base) fee', region.base[0] * vehicle.factor, region.base[1] * vehicle.factor);
  add(`Distance: ${km.toFixed(1)} km`, km * region.perKm[0] * vehicle.factor, km * region.perKm[1] * vehicle.factor);

  const towLow = lines[0].low + lines[1].low;
  const towHigh = lines[0].high + lines[1].high;
  if (timing.surcharge > 0) {
    add(`${timing.name} (+${Math.round(timing.surcharge * 100)}%)`, towLow * timing.surcharge, towHigh * timing.surcharge);
  }
  for (const key of extras) add(EXTRAS[key].name, EXTRAS[key].price[0], EXTRAS[key].price[1]);
  if (days > 0) add(`Storage: ${days} day${days > 1 ? 's' : ''}`, days * STORAGE_PER_DAY[0], days * STORAGE_PER_DAY[1]);

  const subLow = lines.reduce((s, l) => s + l.low, 0);
  const subHigh = lines.reduce((s, l) => s + l.high, 0);
  const tax = { label: region.taxName, low: round2(subLow * region.tax), high: round2(subHigh * region.tax) };

  return {
    lines,
    subtotal: { low: round2(subLow), high: round2(subHigh) },
    tax,
    total: { low: round2(subLow + tax.low), high: round2(subHigh + tax.high) },
  };
}
