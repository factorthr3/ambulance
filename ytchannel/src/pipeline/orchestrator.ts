import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChannelConfig } from '../../config/channel.config.ts';
import type { Job } from '../agents/types.ts';
import { generateIdeas } from '../agents/researcher.ts';
import { writeScript } from '../agents/scriptwriter.ts';
import { reviewScript } from '../agents/reviewer.ts';
import { recordVoice } from '../agents/voice.ts';
import { sourceVisuals } from '../agents/visuals.ts';
import { renderVideo } from '../agents/editor.ts';
import { publish } from '../agents/publisher.ts';
import { distribute } from '../agents/distributor.ts';
import { advance, newJobId, note, recentTitles, saveJob } from './state.ts';
import { assertFfmpegInstalled } from '../integrations/ffmpeg.ts';
import { paths } from '../lib/env.ts';
import { log } from '../lib/logger.ts';

/**
 * The run loop.
 *
 * Each job moves through the stages one at a time and is saved after every
 * one, so a crash or an API outage resumes from where it stopped instead of
 * repeating paid work. A failed job is parked at `failed` with the error on it
 * rather than taking the batch down with it.
 */

const MAX_SCRIPT_REVISIONS = 2;

export async function runPipeline(config: ChannelConfig, count: number): Promise<Job[]> {
  await assertFfmpegInstalled();
  await mkdir(paths.out, { recursive: true });

  const covered = await recentTitles();
  const ideas = await generateIdeas(config, count, covered);
  const finished: Job[] = [];

  for (const idea of ideas) {
    const job: Job = {
      id: newJobId(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      stage: 'idea',
      idea,
      history: [],
    };
    note(job, 'researcher', `Commissioned: ${idea.workingTitle}`);
    await saveJob(job);

    try {
      await produce(config, job);
    } catch (err) {
      job.stage = 'failed';
      job.error = String(err);
      note(job, 'orchestrator', `Failed: ${job.error}`);
      await saveJob(job);
      log.error(`Job ${job.id} failed — the batch continues.`, job.error);
    }

    finished.push(job);
  }

  return finished;
}

/** Drives one job as far as it can go in a single pass. */
export async function produce(config: ChannelConfig, job: Job): Promise<Job> {
  const workDir = join(paths.out, job.id);
  await mkdir(workDir, { recursive: true });

  // --- Script, with a bounded revision loop --------------------------------
  if (job.stage === 'idea') {
    let notes: string[] = [];

    for (let attempt = 0; attempt <= MAX_SCRIPT_REVISIONS; attempt++) {
      job.script = await writeScript(config, job.idea, notes);
      await advance(job, 'scripted', 'writer', `Draft ${attempt + 1}: "${job.script.title}"`);

      job.review = await reviewScript(config, job.script);

      if (job.review.approved) {
        await advance(job, 'reviewed', 'reviewer', `Approved, score ${job.review.qualityScore}`);
        break;
      }

      notes = [...job.review.violations, ...job.review.notes];
      note(job, 'reviewer', `Rejected draft ${attempt + 1}: ${job.review.violations.join(' | ')}`);
      await saveJob(job);

      if (attempt === MAX_SCRIPT_REVISIONS) {
        // Killing the job here is the point. A bad script that reaches upload
        // costs far more than a wasted run.
        await advance(
          job,
          'rejected',
          'reviewer',
          `Abandoned after ${MAX_SCRIPT_REVISIONS + 1} drafts: ${job.review.violations.join(' | ')}`,
        );
        log.warn(`Job ${job.id} abandoned at review — see .state/${job.id}.json`);
        return job;
      }

      log.info(`Revising script (attempt ${attempt + 2})...`);
    }
  }

  // --- Media ---------------------------------------------------------------
  if (job.stage === 'reviewed') {
    job.voice = await recordVoice(job.script!, workDir);
    await advance(job, 'voiced', 'voice', `${job.voice.durationSeconds.toFixed(1)}s of voiceover`);
  }

  if (job.stage === 'voiced') {
    job.visuals = await sourceVisuals(config, job.script!, workDir);
    await advance(job, 'visuals', 'visuals', `${job.visuals.length} asset(s) sourced`);
  }

  if (job.stage === 'visuals') {
    const { videoPath, thumbnailPath } = await renderVideo(
      config,
      job.script!,
      job.voice!,
      job.visuals!,
      workDir,
      job.id,
    );
    job.renderPath = videoPath;
    job.thumbnailPath = thumbnailPath;
    await advance(job, 'rendered', 'editor', `Rendered ${videoPath}`);
  }

  // --- Human gate ----------------------------------------------------------
  if (job.stage === 'rendered' && config.publishing.requireHumanApproval) {
    await advance(
      job,
      'awaiting_approval',
      'orchestrator',
      'Waiting for a human. Approve with: npm run approve -- ' + job.id,
    );
    log.info(`Job ${job.id} is ready for review: ${job.renderPath}`);
    return job;
  }

  return publishAndDistribute(config, job);
}

/** Runs the publish + crosspost tail. Called directly by `approve`. */
export async function publishAndDistribute(config: ChannelConfig, job: Job): Promise<Job> {
  if (job.stage === 'rendered' || job.stage === 'awaiting_approval') {
    const result = await publish(config, job);
    if (result) {
      job.publish = result;
      await advance(job, 'published', 'publisher', `Published ${result.url}`);
    } else {
      note(job, 'publisher', 'YouTube not configured — left as a local render.');
      await saveJob(job);
      return job;
    }
  }

  if (job.stage === 'published') {
    job.distribution = await distribute(config, job);
    const ok = job.distribution.filter((d) => d.ok).length;
    await advance(job, 'distributed', 'distributor', `${ok}/${job.distribution.length} platform(s) posted`);
  }

  return job;
}
