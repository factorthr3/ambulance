#!/usr/bin/env -S npx tsx
import config from '../config/channel.config.ts';
import { runPipeline, publishAndDistribute, produce } from './pipeline/orchestrator.ts';
import { listJobs, loadJob, saveJob, note } from './pipeline/state.ts';
import { analyse } from './agents/analyst.ts';
import { authorise, youtubeConfigured } from './integrations/youtube.ts';
import { assertFfmpegInstalled } from './integrations/ffmpeg.ts';
import { claudeAvailable } from './integrations/anthropic.ts';
import { activeProvider as ttsProvider } from './integrations/tts.ts';
import { activeProvider as visualsProvider } from './integrations/images.ts';
import { log } from './lib/logger.ts';

const [, , command, ...rest] = process.argv;

function flag(name: string, fallback?: string): string | undefined {
  const i = rest.indexOf(`--${name}`);
  return i !== -1 ? rest[i + 1] : fallback;
}

async function main(): Promise<void> {
  switch (command) {
    case 'run': {
      const count = Number(flag('count', String(config.publishing.perRun)));
      log.info(`Running pipeline for ${count} video(s) — ${config.channelName}`);
      const jobs = await runPipeline(config, count);
      summarise(jobs.map((j) => `${j.id}  ${j.stage.padEnd(18)} ${j.script?.title ?? j.idea.workingTitle}`));
      break;
    }

    case 'resume': {
      // Picks a stalled job back up from whatever stage it stopped at.
      const id = rest[0];
      if (!id) throw new Error('Usage: npm run dev -- resume <jobId>');
      const job = await loadJob(id);
      if (job.stage === 'failed') {
        job.stage = job.script ? 'reviewed' : 'idea';
        job.error = undefined;
        note(job, 'cli', 'Retrying after failure.');
        await saveJob(job);
      }
      const done = await produce(config, job);
      log.ok(`Job ${done.id} is now at stage: ${done.stage}`);
      break;
    }

    case 'queue': {
      const jobs = await listJobs();
      if (jobs.length === 0) {
        log.info('No jobs yet. Run: npm run once');
        break;
      }
      summarise(
        jobs.map(
          (j) =>
            `${j.id}  ${j.stage.padEnd(18)} ${(j.script?.title ?? j.idea.workingTitle).slice(0, 52)}` +
            (j.publish?.url ? `\n${' '.repeat(22)}${j.publish.url}` : '') +
            (j.error ? `\n${' '.repeat(22)}error: ${j.error.slice(0, 120)}` : ''),
        ),
      );
      break;
    }

    case 'show': {
      const id = rest[0];
      if (!id) throw new Error('Usage: npm run dev -- show <jobId>');
      console.log(JSON.stringify(await loadJob(id), null, 2));
      break;
    }

    case 'approve': {
      const id = rest[0];
      if (!id) throw new Error('Usage: npm run approve -- <jobId>');
      const job = await loadJob(id);
      if (job.stage !== 'awaiting_approval' && job.stage !== 'rendered') {
        throw new Error(`Job ${id} is at stage "${job.stage}" — nothing to approve.`);
      }
      note(job, 'human', 'Approved for publication.');
      await saveJob(job);
      const done = await publishAndDistribute(config, job);
      log.ok(`Job ${done.id}: ${done.publish?.url ?? 'rendered, not uploaded'}`);
      break;
    }

    case 'reject': {
      const id = rest[0];
      if (!id) throw new Error('Usage: npm run dev -- reject <jobId> [reason]');
      const job = await loadJob(id);
      job.stage = 'rejected';
      note(job, 'human', `Rejected: ${rest.slice(1).join(' ') || 'no reason given'}`);
      await saveJob(job);
      log.ok(`Job ${id} rejected.`);
      break;
    }

    case 'publish': {
      // Publishes everything sitting at the approval gate. Use with care.
      const jobs = (await listJobs()).filter((j) => j.stage === 'awaiting_approval');
      if (jobs.length === 0) {
        log.info('Nothing is waiting for approval.');
        break;
      }
      for (const job of jobs) {
        note(job, 'human', 'Bulk-approved via `publish`.');
        await saveJob(job);
        await publishAndDistribute(config, job);
      }
      break;
    }

    case 'analyse':
    case 'analyze': {
      console.log(await analyse(config));
      break;
    }

    case 'auth-youtube': {
      await authorise();
      break;
    }

    case 'doctor': {
      await doctor();
      break;
    }

    default:
      usage();
  }
}

async function doctor(): Promise<void> {
  const checks: [string, boolean, string][] = [];

  try {
    await assertFfmpegInstalled();
    checks.push(['ffmpeg', true, 'installed']);
  } catch (err) {
    checks.push(['ffmpeg', false, String(err).split('\n')[0]!]);
  }

  checks.push([
    'anthropic',
    claudeAvailable(),
    claudeAvailable() ? 'key present — real scripts' : 'no key — fallback ideas and template scripts',
  ]);

  const tts = ttsProvider();
  checks.push(['tts', tts !== 'mock', tts === 'mock' ? 'mock — silent voiceover' : `using ${tts}`]);

  const vis = visualsProvider();
  checks.push(['visuals', vis !== 'mock', vis === 'mock' ? 'mock — generated cards' : `using ${vis}`]);

  checks.push([
    'youtube',
    youtubeConfigured(),
    youtubeConfigured() ? 'client configured' : 'not configured — renders stay local',
  ]);

  console.log('');
  for (const [name, ok, detail] of checks) {
    console.log(`  ${ok ? '\x1b[32m✓\x1b[0m' : '\x1b[33m•\x1b[0m'} ${name.padEnd(11)} ${detail}`);
  }
  console.log(`\n  audience: ${config.audience}${config.audience === 'made_for_kids' ? '  (COPPA: no personalised ads — see docs/PLAYBOOK.md)' : ''}`);
  console.log(`  approval: ${config.publishing.requireHumanApproval ? 'required before upload' : '\x1b[33mDISABLED — uploads are fully automatic\x1b[0m'}`);
  console.log(`  privacy:  ${config.publishing.privacyStatus}\n`);
}

function summarise(lines: string[]): void {
  console.log('');
  for (const line of lines) console.log(`  ${line}`);
  console.log('');
}

function usage(): void {
  console.log(`
  ytchannel — agent-run faceless shorts pipeline

    npm run doctor              check what is configured
    npm run once                produce one video
    npm run batch               produce three
    npm run queue               list all jobs and their stage
    npm run approve -- <id>     approve a rendered job and publish it
    npm run publish             publish everything at the approval gate
    npm run analyse             pull performance and write the next brief
    npm run auth:youtube        one-time YouTube OAuth consent

    npm run dev -- show <id>    dump a job as JSON
    npm run dev -- resume <id>  retry a stalled or failed job
    npm run dev -- reject <id> [reason]
`);
}

main().catch((err) => {
  log.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
