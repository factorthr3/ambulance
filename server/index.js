// Dispatcher demo backend: Express REST for static/mock data + Socket.IO for the
// live GPS simulation and job lifecycle. In-memory only — nothing is persisted.

import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';

import { AMBULANCES, HOSPITALS, MAP_BOUNDS, CITY_CENTER } from './data.js';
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
  res.json({ bounds: MAP_BOUNDS, center: CITY_CENTER, hospitals: HOSPITALS });
});

app.get('/api/hospitals', (_req, res) => res.json(HOSPITALS));

/**
 * Nearby ambulances with a mock ETA + price estimate for a given pickup and
 * destination. Query: ?pickupLat=&pickupLng=&destinationId=&tier=
 */
app.get('/api/ambulances', (req, res) => {
  const pickup = {
    lat: Number(req.query.pickupLat),
    lng: Number(req.query.pickupLng),
  };
  const destinationId = req.query.destinationId;
  const tier = req.query.tier; // 'serious' | 'non_emergency'
  const destination = HOSPITALS.find((h) => h.id === destinationId);

  if (Number.isNaN(pickup.lat) || Number.isNaN(pickup.lng)) {
    return res.status(400).json({ error: 'pickupLat and pickupLng are required.' });
  }

  const priority = tier === 'serious';
  const list = AMBULANCES.map((amb) => {
    const eta = etaMinutes(amb.home, pickup, { priority });
    const price = destination
      ? priceEstimate(pickup, destination, { level: amb.level })
      : null;
    return {
      id: amb.id,
      name: amb.name,
      level: amb.level,
      plate: amb.plate,
      home: amb.home,
      etaMinutes: eta,
      price,
    };
  }).sort((a, b) => a.etaMinutes - b.etaMinutes);

  res.json(list);
});

// --- Socket.IO -------------------------------------------------------------

io.on('connection', (socket) => {
  // Patients create + track jobs; drivers subscribe to the shared queue.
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
