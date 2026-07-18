// Mock world data for the Dispatcher demo.
//
// The demo takes place in a fictional slice of a city. The MAP_BOUNDS define the
// lat/lng rectangle that the client's custom map component maps onto screen
// coordinates, so every coordinate below should sit comfortably inside it.

export const MAP_BOUNDS = {
  minLat: 40.700,
  maxLat: 40.730,
  minLng: -74.020,
  maxLng: -73.980,
};

export const CITY_CENTER = { lat: 40.715, lng: -74.0 };

// A short, fixed roster of ambulances the demo dispatches from.
// `home` is where the unit idles before a job; the simulation starts each trip
// from here.
export const AMBULANCES = [
  {
    id: 'amb-1',
    name: 'Unit 12 · Metro Medical',
    level: 'ALS', // Advanced Life Support
    plate: 'MED-12',
    home: { lat: 40.722, lng: -73.994 },
  },
  {
    id: 'amb-2',
    name: 'Unit 07 · CityCare Transport',
    level: 'BLS', // Basic Life Support
    plate: 'CTY-07',
    home: { lat: 40.708, lng: -74.011 },
  },
  {
    id: 'amb-3',
    name: 'Unit 21 · Rapid Response',
    level: 'ALS',
    plate: 'RR-21',
    home: { lat: 40.726, lng: -74.008 },
  },
  {
    id: 'amb-4',
    name: 'Unit 33 · CityCare Transport',
    level: 'BLS',
    plate: 'CTY-33',
    home: { lat: 40.703, lng: -73.988 },
  },
];

// Destinations the patient can pick as a drop-off.
export const HOSPITALS = [
  { id: 'hosp-1', name: 'St. Mary General Hospital', lat: 40.718, lng: -73.985, level: 'Level I Trauma' },
  { id: 'hosp-2', name: 'Riverside Medical Center', lat: 40.706, lng: -74.015, level: 'Level II Trauma' },
  { id: 'hosp-3', name: 'Central Community Hospital', lat: 40.728, lng: -74.001, level: 'Community' },
];

export function getAmbulance(id) {
  return AMBULANCES.find((a) => a.id === id);
}

export function getHospital(id) {
  return HOSPITALS.find((h) => h.id === id);
}
