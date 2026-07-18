# Dispatcher — App Brief

**Repo:** github.com/factorthr3/ambulance
**Working name:** Dispatcher
**One-liner:** An Uber-style on-demand booking app for privately-run ambulance services, with a built-in triage step to screen out true emergencies before booking.

## 1. Goal
Build a fully functional demo/prototype (not production-grade, not connected to real emergency services or payment rails) that demonstrates the full user journey: symptom triage → book a private ambulance → track it in real time (simulated) → complete the trip. Must run on iOS, Android, and be viewable/testable in a desktop browser.

## 2. Tech Stack
- **Frontend:** React Native + Expo (managed workflow)
  - `expo start` → iOS/Android via Expo Go
  - `expo start --web` → desktop browser testing
- **Navigation:** React Navigation
- **State:** Zustand
- **Backend:** Node.js + Express, in-memory data store
- **Realtime:** Socket.IO simulating ambulance GPS updates every 2–3 seconds
- **Maps:** Custom lightweight map component (static background + animated markers via lat/lng → screen coordinates). No native maps / no API key.
- **Auth:** Mock only — name/phone entry
- **Payments:** Mock payment screen (always "succeeds")

## 3. User Roles
1. **Patient / Requester** — books the ambulance
2. **Driver / EMT** — accepts jobs, "drives" the simulated route
3. *(Stretch)* Dispatch/Admin dashboard

## 4. Core User Flow
### 4.1 Triage (before any booking)
Rule-based scoring into three tiers:
- **Critical** → hard-stop screen, no booking button
- **Serious** → booking, flagged priority/ALS
- **Non-emergency** → booking, flagged standard/BLS

Triage logic isolated in its own module.

### 4.2 Booking
Pickup + destination selection, 2–3 dummy ambulances with ETA/price, confirm, mock payment.

### 4.3 Live Tracking (simulated GPS)
Backend emits interpolated positions over WebSocket. States:
`dispatched → en_route_to_patient → arrived → en_route_to_hospital → completed`

### 4.4 Driver View
Accept/decline incoming jobs, manually advance status.

### 4.5 Trip Complete
Mock receipt + 1–5 star rating.

## 5. Out of Scope for v1
Real GPS, real payments, real 911 integration, real accounts/DB, production map tiles, HIPAA compliance.

## 6. Repo Structure
```
/app      → Expo React Native app
/server   → Express + Socket.IO backend
/docs     → this brief
```

## 8. Notes
- Working end-to-end demo over polish.
- Triage scoring module isolated and well-commented.
- Persistent "Demo Only — Not for real emergencies" banner.
