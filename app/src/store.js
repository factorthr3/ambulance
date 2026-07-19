// Global demo state (Zustand). Deliberately lightweight — this is a prototype.
//
// Holds: the mock-authenticated user, the current triage answers/result, the
// in-progress booking selections, the live job (updated from socket events), and
// the fetched map/world config.

import { create } from 'zustand';
import { DEFAULT_MAP_BOUNDS } from './config';

export const useStore = create((set) => ({
  // --- Mock auth ---
  user: null, // { name, phone }
  setUser: (user) => set({ user }),

  // --- World / map config (from /api/world) ---
  world: { bounds: DEFAULT_MAP_BOUNDS, center: null, hospitals: [] },
  setWorld: (world) => set({ world }),

  // --- Triage ---
  triageAnswers: {},
  setTriageAnswer: (id, value) =>
    set((s) => ({ triageAnswers: { ...s.triageAnswers, [id]: value } })),
  triageResult: null, // { tier, level, score, reasons }
  setTriageResult: (triageResult) => set({ triageResult }),
  resetTriage: () => set({ triageAnswers: {}, triageResult: null }),

  // --- Booking selections ---
  pickup: null, // { lat, lng, address }
  setPickup: (pickup) => set({ pickup }),
  destination: null, // full hospital object { id, name, level, lat, lng }
  setDestination: (destination) => set({ destination }),
  selectedAmbulance: null, // full ambulance object incl. home coords
  setSelectedAmbulance: (selectedAmbulance) => set({ selectedAmbulance }),

  // --- Live job (patient side) ---
  activeJob: null,
  setActiveJob: (activeJob) => set({ activeJob }),

  // Clear everything booking-related to start a fresh trip.
  resetTrip: () =>
    set({
      triageAnswers: {},
      triageResult: null,
      pickup: null,
      destination: null,
      selectedAmbulance: null,
      activeJob: null,
    }),
}));
