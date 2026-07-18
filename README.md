# 🚑 Dispatcher

An Uber-style on-demand booking prototype for **privately-run ambulance services**,
with a built-in **triage** step that screens out true emergencies before booking.

> **Demo only — not for real emergencies.** No real ambulances, emergency
> services, payments, or medical advice. In a real crisis call your local
> emergency number.

## What it does

Full user journey, end to end:

1. **Triage** — a short rule-based questionnaire sorts the request into
   `critical` (hard-stop, call 911), `serious` (priority / ALS), or
   `non-emergency` (standard / BLS).
2. **Booking** — pick a pickup pin on a custom map + a destination hospital, see
   nearby dummy ambulances with mock ETA and fare, and "pay" on a mock screen.
3. **Live tracking** — the backend streams simulated GPS over Socket.IO and the
   ambulance marker animates along its route in real time.
4. **Driver view** — a separate mode where a driver accepts/declines jobs and
   manually advances trip status.
5. **Trip complete** — mock receipt + 1–5 star rating.

## Repo layout

```
/app      Expo React Native app (patient + driver flows)
/server   Express + Socket.IO backend, mock data, GPS simulation
/docs     project brief
```

## Running it

You need **two terminals**.

### 1. Backend

```bash
cd server
npm install      # first time only
npm start        # http://localhost:4000
```

### 2. App

```bash
cd app
npm install      # first time only
npx expo start           # scan the QR with Expo Go (iOS/Android)
npx expo start --web     # open in a desktop browser
```

The app auto-detects the backend URL:
- **Web** → same host as the page (`localhost:4000`).
- **Expo Go on a phone** → your dev machine's LAN IP (from Expo's host URI),
  port 4000. Your phone and computer must be on the same network.

Override with `EXPO_PUBLIC_SERVER_URL` if needed.

## Trying the full flow

- Open one session as a **patient** (Welcome → Continue as Patient) and complete
  triage + booking. If you leave the request unclaimed, an auto-driver takes over
  after ~8s so the trip still completes.
- Open a **second** session (another browser tab, or a phone) as a **driver**
  (Welcome → Switch to Driver mode) to accept the job and drive it manually.

## Notes

- The triage scoring rules live in [`app/src/triage/`](app/src/triage/) and are
  intentionally isolated + commented — the safety-sensitive part of the demo.
- The GPS simulation lives in [`server/simulation.js`](server/simulation.js).
