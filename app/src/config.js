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

// Fallback map bounds; the live values are fetched from /api/world at startup and
// should match server/data.js.
export const DEFAULT_MAP_BOUNDS = {
  minLat: 40.7,
  maxLat: 40.73,
  minLng: -74.02,
  maxLng: -73.98,
};
