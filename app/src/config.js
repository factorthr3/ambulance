// Resolves the Dispatcher backend URL for whatever platform we're running on.
//
// - Web: talk to the same host the page is served from (localhost during dev).
// - Native (Expo Go): derive the dev machine's LAN IP from Expo's host URI so a
//   physical phone can reach the server without hardcoding an IP.
//
// Override with EXPO_PUBLIC_SERVER_URL if you need to point somewhere specific.

import { Platform } from 'react-native';
import Constants from 'expo-constants';

const SERVER_PORT = 4000;

function resolveHost() {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return window.location.hostname || 'localhost';
  }
  const hostUri =
    Constants.expoConfig?.hostUri ||
    Constants.expoGoConfig?.debuggerHost ||
    Constants.manifest?.debuggerHost ||
    '';
  const host = hostUri.split(':')[0];
  return host || 'localhost';
}

export const SERVER_URL =
  process.env.EXPO_PUBLIC_SERVER_URL || `http://${resolveHost()}:${SERVER_PORT}`;

// Optional getAddress.io API key (free tier). When set, a full UK postcode
// expands to its individual house-level addresses. Get one at
// https://getaddress.io and set EXPO_PUBLIC_GETADDRESS_KEY in app/.env.
export const GETADDRESS_KEY = process.env.EXPO_PUBLIC_GETADDRESS_KEY || '';

// Fallback map bounds (greater London); live values come from /api/world.
export const DEFAULT_MAP_BOUNDS = {
  minLat: 51.44,
  maxLat: 51.58,
  minLng: -0.28,
  maxLng: 0.02,
};

// Default map view when nothing is selected yet — the UK.
export const UK_CENTER = { lat: 54.0, lng: -2.5 };
