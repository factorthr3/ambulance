// UK address autocomplete + reverse geocoding via OpenStreetMap Nominatim.
//
// Nominatim is free and needs no API key. We restrict results to Great Britain
// (countrycodes=gb) and debounce in the UI to respect its usage policy
// (~1 request/second). This is fine for a demo; a production app would use a
// dedicated geocoder with an API key.

const BASE = 'https://nominatim.openstreetmap.org';

/**
 * Search UK addresses matching `query`. Returns
 * [{ label, lat, lng }] (up to `limit`).
 */
export async function searchUKAddress(query, { limit = 6, signal } = {}) {
  const q = query.trim();
  if (q.length < 3) return [];
  const params = new URLSearchParams({
    q,
    format: 'jsonv2',
    addressdetails: '0',
    countrycodes: 'gb',
    limit: String(limit),
  });
  const res = await fetch(`${BASE}/search?${params}`, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Address lookup failed (${res.status})`);
  const data = await res.json();
  return data.map((r) => ({
    label: r.display_name,
    lat: Number(r.lat),
    lng: Number(r.lon),
  }));
}

/** Reverse geocode a dropped pin into a short address label (best effort). */
export async function reverseGeocode(lat, lng, { signal } = {}) {
  const params = new URLSearchParams({
    lat: String(lat),
    lon: String(lng),
    format: 'jsonv2',
    zoom: '18',
  });
  try {
    const res = await fetch(`${BASE}/reverse?${params}`, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.display_name || null;
  } catch {
    return null;
  }
}
