// Lightweight geo helpers for the Dispatcher demo.
// All coordinates are plain { lat, lng } objects. Distances are approximate and
// only need to be good enough to produce believable ETAs/prices for a demo.

const EARTH_RADIUS_KM = 6371;

const toRad = (deg) => (deg * Math.PI) / 180;

/** Great-circle distance in kilometers between two { lat, lng } points. */
export function distanceKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

/** Linear interpolation between two points. t in [0, 1]. */
export function lerpPoint(a, b, t) {
  const clamped = Math.max(0, Math.min(1, t));
  return {
    lat: a.lat + (b.lat - a.lat) * clamped,
    lng: a.lng + (b.lng - a.lng) * clamped,
  };
}

/**
 * Rough ETA (minutes) for a leg, assuming an average urban ambulance speed.
 * Priority (ALS) units are modeled as a bit faster.
 */
export function etaMinutes(from, to, { priority = false } = {}) {
  const speedKmh = priority ? 45 : 35;
  const minutes = (distanceKm(from, to) / speedKmh) * 60;
  return Math.max(2, Math.round(minutes));
}

/**
 * Mock fare estimate. Base fee + per-km, with a surcharge for ALS-level units.
 * Returned as a whole-dollar number.
 */
export function priceEstimate(from, to, { level = 'BLS' } = {}) {
  const km = distanceKm(from, to);
  const base = level === 'ALS' ? 120 : 75;
  const perKm = level === 'ALS' ? 14 : 9;
  return Math.round(base + km * perKm);
}
