// Mock world data for the Dispatcher demo — UK / London edition.
//
// Ambulances and hospitals are generated *near whatever pickup the user picks*
// (via UK address autocomplete), so the demo works anywhere in Great Britain
// while still using entirely mock units and destinations.

export const CITY_CENTER = { lat: 51.5074, lng: -0.1278 }; // central London

// Rough greater-London box; only used as a default view / native fallback grid.
export const MAP_BOUNDS = {
  minLat: 51.44,
  maxLat: 51.58,
  minLng: -0.28,
  maxLng: 0.02,
};

// Move a point by a north/east offset in kilometres.
function offset(p, dNorthKm, dEastKm) {
  const lat = p.lat + dNorthKm / 111;
  const lng = p.lng + dEastKm / (111 * Math.cos((p.lat * Math.PI) / 180));
  return { lat, lng };
}

const AMBULANCE_TEMPLATES = [
  { unit: '12', company: 'Metro Medical', level: 'ALS', plate: 'LA51 MED', north: 0.7, east: 0.6 },
  { unit: '07', company: 'CityCare Transport', level: 'BLS', plate: 'LC07 CTY', north: -0.9, east: -0.5 },
  { unit: '21', company: 'Rapid Response', level: 'ALS', plate: 'LR21 RPD', north: 0.4, east: -0.8 },
  { unit: '33', company: 'CountyCare Ambulance', level: 'BLS', plate: 'LC33 CNY', north: -0.6, east: 0.9 },
];

/** Mock ambulances stationed a short distance from the pickup. */
export function generateAmbulances(pickup) {
  return AMBULANCE_TEMPLATES.map((t, i) => ({
    id: `amb-${i + 1}`,
    name: `Unit ${t.unit} · ${t.company}`,
    level: t.level, // ALS = Advanced Life Support, BLS = Basic Life Support
    plate: t.plate,
    home: offset(pickup, t.north, t.east),
  }));
}

const HOSPITAL_TEMPLATES = [
  { name: "St Thomas' Hospital", level: 'Major Trauma Centre', north: 1.4, east: 0.3 },
  { name: 'Royal London Hospital', level: 'Major Trauma Centre', north: -1.8, east: 1.2 },
  { name: "Guy's Hospital", level: 'Acute / A&E', north: 0.9, east: -1.3 },
];

/** Mock destination hospitals near the pickup. */
export function generateHospitals(pickup) {
  return HOSPITAL_TEMPLATES.map((h, i) => {
    const pos = offset(pickup, h.north, h.east);
    return { id: `hosp-${i + 1}`, name: h.name, level: h.level, lat: pos.lat, lng: pos.lng };
  });
}
