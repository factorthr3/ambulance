import { mkdir, readFile, writeFile, rename, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Job, Stage } from '../agents/types.ts';
import { paths } from '../lib/env.ts';

/**
 * Job store. Deliberately a directory of JSON files rather than a database:
 * the whole point of an unattended pipeline is that when something goes wrong
 * at 3am you can read the job with `cat` and fix it with a text editor.
 */

const dir = paths.state;

async function ensureDir(): Promise<void> {
  await mkdir(dir, { recursive: true });
}

function jobPath(id: string): string {
  return join(dir, `${id}.json`);
}

export function newJobId(): string {
  const date = new Date().toISOString().slice(0, 10);
  return `${date}-${randomUUID().slice(0, 8)}`;
}

/** Atomic write — a crash mid-save must never leave a half-written job. */
export async function saveJob(job: Job): Promise<void> {
  await ensureDir();
  job.updatedAt = new Date().toISOString();
  const tmp = `${jobPath(job.id)}.tmp`;
  await writeFile(tmp, JSON.stringify(job, null, 2), 'utf8');
  await rename(tmp, jobPath(job.id));
}

export async function loadJob(id: string): Promise<Job> {
  const raw = await readFile(jobPath(id), 'utf8');
  return JSON.parse(raw) as Job;
}

export async function listJobs(): Promise<Job[]> {
  await ensureDir();
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  const jobs = await Promise.all(
    files.map(async (f) => JSON.parse(await readFile(join(dir, f), 'utf8')) as Job),
  );
  return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function jobsAtStage(stage: Stage): Promise<Job[]> {
  return (await listJobs()).filter((j) => j.stage === stage);
}

export function note(job: Job, agent: string, message: string): void {
  job.history.push({ at: new Date().toISOString(), agent, message });
}

export async function advance(job: Job, stage: Stage, agent: string, message: string): Promise<void> {
  job.stage = stage;
  note(job, agent, message);
  await saveJob(job);
}

/** Recent titles, so the researcher does not propose the same idea twice. */
export async function recentTitles(limit = 40): Promise<string[]> {
  const jobs = await listJobs();
  return jobs
    .slice(0, limit)
    .map((j) => j.script?.title ?? j.idea.workingTitle)
    .filter(Boolean);
}
