// Dispatcher demo backend: Express REST for mock data + Socket.IO for the live
// GPS simulation and job lifecycle. In-memory only — nothing is persisted.

import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';

import { MAP_BOUNDS, CITY_CENTER, generateAmbulances, generateHospitals } from './data.js';
import { etaMinutes, priceEstimate } from './geo.js';
import { Simulation } from './simulation.js';

const PORT = process.env.PORT || 4000;

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const sim = new Simulation(io);

// --- REST endpoints --------------------------------------------------------

app.get('/health', (_req, res) => res.json({ ok: true }));

app.get('/api/world', (_req, res) => {
  res.json({ bounds: MAP_BOUNDS, center: CITY_CENTER });
});

/** Mock destination hospitals near a pickup. Query: ?lat=&lng= */
app.get('/api/hospitals', (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    return res.status(400).json({ error: 'lat and lng are required.' });
  }
  res.json(generateHospitals({ lat, lng }));
});

/**
 * Nearby ambulances with a mock ETA + price estimate.
 * Query: ?pickupLat=&pickupLng=&destLat=&destLng=&tier=
 */
app.get('/api/ambulances', (req, res) => {
  const pickup = { lat: Number(req.query.pickupLat), lng: Number(req.query.pickupLng) };
  if (Number.isNaN(pickup.lat) || Number.isNaN(pickup.lng)) {
    return res.status(400).json({ error: 'pickupLat and pickupLng are required.' });
  }
  const destLat = Number(req.query.destLat);
  const destLng = Number(req.query.destLng);
  const destination =
    Number.isNaN(destLat) || Number.isNaN(destLng) ? null : { lat: destLat, lng: destLng };
  const priority = req.query.tier === 'serious';

  const list = generateAmbulances(pickup)
    .map((amb) => ({
      ...amb,
      etaMinutes: etaMinutes(amb.home, pickup, { priority }),
      price: destination ? priceEstimate(pickup, destination, { level: amb.level }) : null,
    }))
    .sort((a, b) => a.etaMinutes - b.etaMinutes);

  res.json(list);
});

// --- Socket.IO -------------------------------------------------------------

io.on('connection', (socket) => {
  socket.on('driver:subscribe', () => socket.join('drivers'));

  socket.on('booking:create', (payload, cb) => {
    const result = sim.createJob(payload, socket);
    cb?.(result);
  });

  socket.on('job:subscribe', ({ jobId }, cb) => {
    socket.join(`job:${jobId}`);
    cb?.({ ok: true });
  });

  socket.on('job:accept', ({ jobId }, cb) => cb?.(sim.accept(jobId)));
  socket.on('job:decline', ({ jobId }, cb) => cb?.(sim.decline(jobId)));
  socket.on('job:advance', ({ jobId }, cb) => cb?.(sim.advance(jobId)));
  socket.on('job:cancel', ({ jobId }, cb) => cb?.(sim.cancel(jobId)));
  socket.on('job:rate', ({ jobId, stars }, cb) => cb?.(sim.rate(jobId, stars)));
});

server.listen(PORT, () => {
  console.log(`Dispatcher server listening on http://localhost:${PORT}`);
});
