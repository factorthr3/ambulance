import type { ChannelConfig } from '../../config/channel.config.ts';
import type { Job, PublishResult } from './types.ts';
import { uploadVideo, youtubeConfigured } from '../integrations/youtube.ts';
import { log } from '../lib/logger.ts';

/**
 * Publisher agent — uploads the render to YouTube.
 *
 * If YouTube is not configured the job is left at `rendered` with the file on
 * disk, so an unconfigured run still produces something you can upload by hand.
 */

export async function publish(config: ChannelConfig, job: Job): Promise<PublishResult | null> {
  if (!job.renderPath || !job.script) throw new Error(`Job ${job.id} has nothing to publish.`);

  if (!youtubeConfigured()) {
    log.warn(
      `YouTube not configured — "${job.script.title}" is rendered at ${job.renderPath} but not uploaded. ` +
        'Set YOUTUBE_CLIENT_ID/SECRET and run: npm run auth:youtube',
    );
    return null;
  }

  const description = buildDescription(config, job);
  const sourcesComment = buildSourcesComment(job);

  const { videoId, url } = await uploadVideo({
    videoPath: job.renderPath,
    thumbnailPath: job.thumbnailPath,
    title: job.script.title,
    description,
    tags: job.script.tags,
    privacyStatus: config.publishing.privacyStatus,
    madeForKids: config.audience === 'made_for_kids',
    firstComment: sourcesComment,
  });

  log.ok(`Published: ${url}`);
  return { videoId, url, publishedAt: new Date().toISOString() };
}

function buildDescription(config: ChannelConfig, job: Job): string {
  const script = job.script!;
  const hashtags = script.tags.slice(0, 3).map((t) => `#${t.replace(/\s+/g, '')}`).join(' ');
  const attributions = [...new Set((job.visuals ?? []).map((v) => v.attribution))];

  return [
    script.description,
    hashtags,
    config.publishing.descriptionFooter.trim(),
    attributions.length ? `\nVisuals: ${attributions.join(' · ')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

function buildSourcesComment(job: Job): string | undefined {
  const sources = job.script?.sources ?? [];
  if (sources.length === 0) return undefined;
  return ['Sources for this one:', ...sources.map((s) => `• ${s.claim} — ${s.source}`)].join('\n');
}
