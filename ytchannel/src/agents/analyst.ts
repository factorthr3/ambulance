import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChannelConfig } from '../../config/channel.config.ts';
import { recentStats, youtubeConfigured } from '../integrations/youtube.ts';
import { ask, claudeAvailable } from '../integrations/anthropic.ts';
import { listJobs } from '../pipeline/state.ts';
import { paths } from '../lib/env.ts';
import { log } from '../lib/logger.ts';

/**
 * Analyst agent — closes the loop.
 *
 * Pulls performance for what has already shipped, groups it by series, and
 * writes a short brief the researcher reads on the next run. Without this the
 * channel is a content treadmill with no learning in it.
 */

export async function analyse(config: ChannelConfig): Promise<string> {
  if (!youtubeConfigured()) {
    const msg = 'YouTube not configured — no analytics to pull yet.';
    log.warn(msg);
    return msg;
  }

  const stats = await recentStats(30);
  if (stats.length === 0) {
    const msg = 'No published videos yet — nothing to learn from.';
    log.info(msg);
    return msg;
  }

  // Map videos back to the series that produced them.
  const jobs = await listJobs();
  const seriesOf = new Map<string, string>();
  for (const job of jobs) {
    if (job.publish?.videoId) seriesOf.set(job.publish.videoId, job.idea.seriesId);
  }

  const bySeries = new Map<string, { views: number; count: number }>();
  for (const s of stats) {
    const series = seriesOf.get(s.videoId) ?? 'unknown';
    const entry = bySeries.get(series) ?? { views: 0, count: 0 };
    entry.views += s.views;
    entry.count += 1;
    bySeries.set(series, entry);
  }

  const ranked = [...stats].sort((a, b) => b.views - a.views);
  const table = [...bySeries.entries()]
    .map(([id, v]) => `${id}: ${v.count} videos, ${v.views} views, ${Math.round(v.views / v.count)} avg`)
    .join('\n');

  const summary = [
    `Videos analysed: ${stats.length}`,
    `Total views: ${stats.reduce((a, s) => a + s.views, 0)}`,
    '',
    'By series:',
    table,
    '',
    'Top 5:',
    ...ranked.slice(0, 5).map((s) => `  ${s.views} views — ${s.title}`),
    '',
    'Bottom 5:',
    ...ranked.slice(-5).map((s) => `  ${s.views} views — ${s.title}`),
  ].join('\n');

  let brief = summary;

  if (claudeAvailable()) {
    const insight = await ask({
      system:
        'You analyse short-form video performance. You give specific, testable direction, ' +
        'never generic advice like "post consistently" or "engage your audience". ' +
        'If the sample is too small to conclude anything, you say so plainly.',
      label: 'analyst',
      maxTokens: 1200,
      user: `Channel: ${config.channelName} — ${config.niche}

Series formats:
${config.series.map((s) => `- ${s.id}: ${s.premise}`).join('\n')}

Performance:
${summary}

Write a brief for the next commissioning run:
1. What the data actually supports (and what the sample is too small to say).
2. Which series to lean into or drop, with the numbers behind it.
3. Three specific idea directions to try next.
Keep it under 300 words.`,
    });
    brief = `${summary}\n\n---\n\n${insight}`;
  }

  await mkdir(paths.out, { recursive: true });
  const path = join(paths.out, 'analytics-brief.md');
  await writeFile(path, `# Analytics brief\n\nGenerated ${new Date().toISOString()}\n\n${brief}\n`, 'utf8');

  log.ok(`Analytics brief written to ${path}`);
  return brief;
}
