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

// --- 1. House-level addresses for a postcode (getAddress.io) ----------------

async function findAddressesByPostcode(postcode, signal) {
  const pc = formatPostcode(postcode).replace(/\s+/g, '');
  const url = `${GETADDRESS}/find/${encodeURIComponent(pc)}?api-key=${GETADDRESS_KEY}&expand=true`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`getAddress ${res.status}`);
  const data = await res.json();
  const centreLat = Number(data.latitude);
  const centreLng = Number(data.longitude);
  const nice = formatPostcode(postcode);
  return (data.addresses || []).map((a) => {
    const parts = [a.line_1, a.line_2, a.line_3, a.town_or_city].map((s) => (s || '').trim()).filter(Boolean);
    const label = `${parts.join(', ')}, ${nice}`;
    const lat = Number(a.latitude) || centreLat;
    const lng = Number(a.longitude) || centreLng;
    return { label, lat, lng };
  });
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
    // Try house-level results first (needs a key).
    if (GETADDRESS_KEY) {
      try {
        const list = await findAddressesByPostcode(q, signal);
        if (list.length) return { suggestions: list };
      } catch {
        /* fall through to centroid */
      }
    }
    // Free fallback: snap to the exact postcode location.
    const c = await postcodeCentroid(q, signal);
    if (c) {
      return {
        suggestions: [{ label: `${c.postcode}${c.area ? ` — ${c.area}` : ''}`, lat: c.lat, lng: c.lng }],
        note: GETADDRESS_KEY
          ? undefined
          : 'Showing the postcode location. Add a free getAddress.io key to list individual house addresses.',
      };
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
