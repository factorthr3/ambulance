// UK address lookup for the Dispatcher demo.
//
// Three data sources, in order of usefulness for a pickup search:
//
//  1. getAddress.io  — house-level UK addresses for a full postcode
//     (e.g. "113 Bramley Way, Ashtead"). Requires a free API key set as
//     EXPO_PUBLIC_GETADDRESS_KEY. This is the ONLY way to enumerate individual
//     delivery addresses under a postcode — that data comes from Royal Mail PAF
//     and is not in OpenStreetMap.
//  2. postcodes.io   — free, no key. Resolves a full postcode to its exact
//     coordinates + ward, so even without a getAddress key a postcode snaps to
//     the right place (not just a district centroid).
//  3. Nominatim (OSM) — free, no key. General street/place/postcode search for
//     everything that isn't a full postcode.

import { GETADDRESS_KEY } from './config';

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const POSTCODES_IO = 'https://api.postcodes.io';
const GETADDRESS = 'https://api.getaddress.io';

const POSTCODE_RE = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/i;

export function isUKPostcode(s) {
  return POSTCODE_RE.test((s || '').trim());
}

/** Normalise "kt211rb" -> "KT21 1RB". */
export function formatPostcode(s) {
  const m = (s || '').trim().toUpperCase().match(POSTCODE_RE);
  return m ? `${m[1]} ${m[2]}` : (s || '').trim().toUpperCase();
}

export const hasAddressKey = !!GETADDRESS_KEY;

// --- 1. House-level addresses (getAddress.io autocomplete + get) ------------
//
// getAddress.io's modern flow is two steps:
//   /autocomplete/{term}?api-key=  -> [{ id, address }]  (no coordinates)
//   /get/{id}?api-key=             -> { latitude, longitude, ... }
// The autocomplete endpoint is DOMAIN-LOCKED: the calling site's domain must be
// on the key's allowed list in the getAddress.io dashboard (add `localhost` for
// local dev). Otherwise it returns 401. `resolveAddressId` fetches coordinates
// only when the user actually selects a suggestion (1 request, not N).

class UnauthorizedDomain extends Error {}

async function autocompleteAddresses(term, signal) {
  const url = `${GETADDRESS}/autocomplete/${encodeURIComponent(term)}?api-key=${GETADDRESS_KEY}`;
  const res = await fetch(url, { signal });
  if (res.status === 401) throw new UnauthorizedDomain('getAddress 401');
  if (!res.ok) throw new Error(`getAddress ${res.status}`);
  const data = await res.json();
  return (data.suggestions || []).map((s) => ({ label: s.address, addressId: s.id }));
}

/** Resolve a getAddress.io suggestion id to { lat, lng } (called on select). */
export async function resolveAddressId(id, signal) {
  const res = await fetch(`${GETADDRESS}/get/${encodeURIComponent(id)}?api-key=${GETADDRESS_KEY}`, { signal });
  if (!res.ok) throw new Error(`getAddress get ${res.status}`);
  const d = await res.json();
  return { lat: Number(d.latitude), lng: Number(d.longitude) };
}

// --- 2. Postcode -> exact coordinates (postcodes.io) ------------------------

async function postcodeCentroid(postcode, signal) {
  const pc = formatPostcode(postcode);
  const res = await fetch(`${POSTCODES_IO}/postcodes/${encodeURIComponent(pc)}`, { signal });
  if (!res.ok) return null;
  const { result } = await res.json();
  if (!result) return null;
  const area = [result.admin_ward, result.admin_district].filter(Boolean).join(', ');
  return { lat: result.latitude, lng: result.longitude, area, postcode: pc };
}

// --- 3. General address/place search (Nominatim) ---------------------------

async function searchNominatim(query, { limit = 6, signal } = {}) {
  const params = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    countrycodes: 'gb',
    limit: String(limit),
  });
  const res = await fetch(`${NOMINATIM}/search?${params}`, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Nominatim ${res.status}`);
  const data = await res.json();
  return data.map((r) => ({ label: r.display_name, lat: Number(r.lat), lng: Number(r.lon) }));
}

// --- Public API ------------------------------------------------------------

/**
 * Smart UK address search.
 * @returns {{ suggestions: Array<{label,lat,lng}>, note?: string }}
 */
export async function searchAddresses(query, { signal } = {}) {
  const q = (query || '').trim();
  if (q.length < 3) return { suggestions: [] };

  if (isUKPostcode(q)) {
    // Try house-level results first (needs a key + an authorised domain).
    let domainBlocked = false;
    if (GETADDRESS_KEY) {
      try {
        const list = await autocompleteAddresses(formatPostcode(q), signal);
        if (list.length) return { suggestions: list };
      } catch (e) {
        // A blocked domain surfaces client-side as a CORS "Failed to fetch"
        // (the 401 carries no CORS headers), so treat any failure as the most
        // likely cause: the domain isn't authorised for the key.
        domainBlocked = true;
      }
    }
    // Fallback: snap to the exact postcode location (free, no key).
    const c = await postcodeCentroid(q, signal);
    if (c) {
      let note;
      if (domainBlocked)
        note = `Postcode located, but house-level results are blocked: add this app's domain (e.g. "localhost") to your getAddress.io key's allowed domains.`;
      else if (!GETADDRESS_KEY)
        note = 'Showing the postcode location. Add a free getAddress.io key to list individual house addresses.';
      return { suggestions: [{ label: `${c.postcode}${c.area ? ` — ${c.area}` : ''}`, lat: c.lat, lng: c.lng }], note };
    }
  }

  return { suggestions: await searchNominatim(q, { signal }) };
}

/** Reverse geocode a dropped pin into a short address label (best effort). */
export async function reverseGeocode(lat, lng, { signal } = {}) {
  const params = new URLSearchParams({ lat: String(lat), lon: String(lng), format: 'jsonv2', zoom: '18' });
  try {
    const res = await fetch(`${NOMINATIM}/reverse?${params}`, { signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.display_name || null;
  } catch {
    return null;
  }
}
