// GPS + job-lifecycle simulation for the Dispatcher demo.
//
// This module owns all live job state in memory. It drives ambulance positions
// by interpolating along two legs (home -> pickup, then pickup -> hospital) and
// pushes updates to connected clients over Socket.IO on a fixed tick.
//
// Status chain (matches the brief):
//   requested -> dispatched -> en_route_to_patient -> arrived
//             -> en_route_to_hospital -> completed
// Terminal side-states: declined, cancelled.

import { randomUUID } from 'node:crypto';
import { lerpPoint, etaMinutes, priceEstimate } from './geo.js';

const TICK_MS = 2000; // how often positions/updates are pushed (brief: every 2–3s)
const AUTO_ACCEPT_MS = 8000; // if no real driver accepts, a virtual driver takes over
const AUTO_STEP_MS = 4000; // pause a virtual driver holds at each manual decision point

// Compress real-world ETAs into a snappy demo timescale.
function legDurationMs(from, to, priority) {
  const mins = etaMinutes(from, to, { priority });
  return Math.max(14000, Math.min(34000, mins * 1600));
}

export class Simulation {
  constructor(io) {
    this.io = io;
    this.jobs = new Map(); // jobId -> job
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** Public snapshot of a job, safe to send to clients. */
  serialize(job) {
    return {
      id: job.id,
      status: job.status,
      patient: job.patient,
      pickup: job.pickup,
      destination: job.destination,
      ambulance: job.ambulance,
      triageTier: job.triageTier,
      level: job.level,
      price: job.price,
      etaMinutes: job.etaToPatient,
      position: job.position,
      progress: Number(job.progress.toFixed(3)),
      statusHistory: job.statusHistory,
      arrivedAtDestination: job.arrivedAtDestination,
      rating: job.rating ?? null,
      autoDriver: job.autoDriver,
      createdAt: job.createdAt,
    };
  }

  setStatus(job, status) {
    if (job.status === status) return;
    job.status = status;
    job.statusHistory.push({ status, at: Date.now() });
  }

  emitJob(job) {
    const snap = this.serialize(job);
    this.io.to(`job:${job.id}`).emit('job:update', snap);
    this.io.to('drivers').emit('job:update', snap);
  }

  // --- Job creation --------------------------------------------------------

  createJob(payload, socket) {
    // The client sends the full chosen ambulance + destination objects (they are
    // generated near the pickup, not from a fixed roster).
    const ambulance = payload.ambulance;
    const destination = payload.destination;
    if (!ambulance?.home || !destination?.lat) {
      return { error: 'Invalid ambulance or destination.' };
    }

    const pickup = payload.pickup; // { lat, lng, address }
    const priority = payload.triageTier === 'serious';

    const job = {
      id: randomUUID(),
      status: 'requested',
      patient: payload.patient, // { name, phone }
      pickup,
      destination,
      ambulance,
      triageTier: payload.triageTier,
      level: payload.level ?? ambulance.level,
      price: priceEstimate(pickup, destination, { level: ambulance.level }),
      etaToPatient: etaMinutes(ambulance.home, pickup, { priority }),
      position: { ...ambulance.home },
      progress: 0,
      statusHistory: [{ status: 'requested', at: Date.now() }],
      leg: null,
      autoDriver: false,
      arrivedAtDestination: false,
      rating: null,
      createdAt: Date.now(),
      _autoAcceptTimer: null,
      _autoStepTimer: null,
    };

    this.jobs.set(job.id, job);
    if (socket) socket.join(`job:${job.id}`);

    // Let drivers see the new request.
    this.io.to('drivers').emit('job:new', this.serialize(job));

    // Fallback so a solo patient demo still progresses without a driver.
    job._autoAcceptTimer = setTimeout(() => {
      if (job.status === 'requested') this.accept(job.id, { auto: true });
    }, AUTO_ACCEPT_MS);

    return { job: this.serialize(job) };
  }

  // --- Driver / lifecycle actions -----------------------------------------

  accept(jobId, { auto = false } = {}) {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'requested') return { error: 'Job not available.' };
    clearTimeout(job._autoAcceptTimer);
    job.autoDriver = auto;

    this.setStatus(job, 'dispatched');
    this.beginLeg(job, job.ambulance.home, job.pickup, 'en_route_to_patient');
    this.emitJob(job);
    if (auto) this.io.to('drivers').emit('job:removed', { id: job.id });
    return { job: this.serialize(job) };
  }

  decline(jobId) {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'requested') return { error: 'Job not available.' };
    // In the demo, declining just hides it from that driver; the auto-accept
    // fallback still fires so the patient is never stranded.
    this.io.to('drivers').emit('job:removed', { id: job.id });
    return { ok: true };
  }

  /**
   * Advance a job through its driver-controlled decision points:
   *   arrived -> en_route_to_hospital   ("patient picked up")
   *   en_route_to_hospital(at dest) -> completed  ("trip complete")
   */
  advance(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return { error: 'Unknown job.' };

    if (job.status === 'arrived') {
      this.beginLeg(job, job.pickup, job.destination, 'en_route_to_hospital');
      this.emitJob(job);
      return { job: this.serialize(job) };
    }
    if (job.status === 'en_route_to_hospital' && job.arrivedAtDestination) {
      this.complete(job);
      return { job: this.serialize(job) };
    }
    return { error: `Cannot advance from status "${job.status}".` };
  }

  complete(job) {
    job.leg = null;
    job.progress = 1;
    this.setStatus(job, 'completed');
    this.emitJob(job);
  }

  cancel(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return { error: 'Unknown job.' };
    clearTimeout(job._autoAcceptTimer);
    clearTimeout(job._autoStepTimer);
    job.leg = null;
    this.setStatus(job, 'cancelled');
    this.emitJob(job);
    this.io.to('drivers').emit('job:removed', { id: job.id });
    return { ok: true };
  }

  rate(jobId, stars) {
    const job = this.jobs.get(jobId);
    if (!job) return { error: 'Unknown job.' };
    job.rating = Math.max(1, Math.min(5, Math.round(stars)));
    this.emitJob(job);
    return { job: this.serialize(job) };
  }

  // --- Simulation internals ------------------------------------------------

  beginLeg(job, from, to, arriveStatus) {
    const priority = job.triageTier === 'serious';
    job.leg = {
      from: { ...from },
      to: { lat: to.lat, lng: to.lng },
      startedAt: Date.now(),
      durationMs: legDurationMs(from, to, priority),
      arriveStatus,
    };
    job.progress = 0;
    job.position = { ...from };
    this.setStatus(job, arriveStatus);
  }

  tick() {
    const now = Date.now();
    for (const job of this.jobs.values()) {
      if (!job.leg) continue;
      const t = (now - job.leg.startedAt) / job.leg.durationMs;
      job.progress = Math.max(0, Math.min(1, t));
      job.position = lerpPoint(job.leg.from, job.leg.to, job.progress);

      if (t >= 1) {
        this.onLegComplete(job);
      }
      this.emitJob(job);
    }
  }

  onLegComplete(job) {
    const arriveStatus = job.leg.arriveStatus;
    job.leg = null;
    job.progress = 1;

    if (arriveStatus === 'en_route_to_patient') {
      // Reaching the patient is a physical fact — auto-mark arrival.
      this.setStatus(job, 'arrived');
      this.scheduleAutoStep(job);
    } else if (arriveStatus === 'en_route_to_hospital') {
      job.arrivedAtDestination = true;
      // Stay en route until the driver taps "complete" (or the virtual driver does).
      this.scheduleAutoStep(job);
    }
  }

  // When a virtual driver is in control, auto-advance the manual decision points.
  scheduleAutoStep(job) {
    if (!job.autoDriver) return;
    clearTimeout(job._autoStepTimer);
    job._autoStepTimer = setTimeout(() => this.advance(job.id), AUTO_STEP_MS);
  }

  stop() {
    clearInterval(this.timer);
    for (const job of this.jobs.values()) {
      clearTimeout(job._autoAcceptTimer);
      clearTimeout(job._autoStepTimer);
    }
  }
}
