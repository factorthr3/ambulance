import { stat } from 'node:fs/promises';
import type { ChannelConfig } from '../../config/channel.config.ts';
import type { DistributionResult, Job } from './types.ts';
import { env } from '../lib/env.ts';
import { withRetry, sleep } from '../lib/retry.ts';
import { log } from '../lib/logger.ts';

/**
 * Distributor agent — crossposts the same render to other short-form
 * platforms.
 *
 * Read docs/SETUP.md before enabling either of these. Both APIs require an
 * approved developer app, and TikTok in particular will only allow direct
 * publishing after an audit — unaudited apps can upload to drafts only.
 * A platform without credentials is skipped, never failed.
 */

export async function distribute(config: ChannelConfig, job: Job): Promise<DistributionResult[]> {
  const results: DistributionResult[] = [];
  if (!job.renderPath) return results;

  if (config.distribution.tiktok) {
    results.push(await run('tiktok', () => postToTikTok(job)));
  }
  if (config.distribution.instagram) {
    results.push(await run('instagram', () => postToInstagram(job)));
  }

  for (const r of results) {
    if (r.ok) log.ok(`${r.platform}: ${r.url ?? 'posted'}`);
    else log.warn(`${r.platform}: ${r.error}`);
  }
  return results;
}

async function run(
  platform: string,
  fn: () => Promise<{ url?: string }>,
): Promise<DistributionResult> {
  try {
    const { url } = await fn();
    return { platform, ok: true, url };
  } catch (err) {
    return { platform, ok: false, error: String(err) };
  }
}

/**
 * TikTok Content Posting API. Uploads into the account's drafts (inbox), which
 * is what an unaudited app is permitted to do. The user taps publish in-app.
 */
async function postToTikTok(job: Job): Promise<{ url?: string }> {
  const token = env('TIKTOK_ACCESS_TOKEN');
  if (!token) throw new Error('TIKTOK_ACCESS_TOKEN not set — skipped.');

  const size = (await stat(job.renderPath!)).size;

  const init = await withRetry(
    async () => {
      const res = await fetch('https://open.tiktokapis.com/v2/post/publish/inbox/video/init/', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_info: {
            source: 'FILE_UPLOAD',
            video_size: size,
            chunk_size: size,
            total_chunk_count: 1,
          },
        }),
      });
      if (!res.ok) throw new Error(`TikTok init ${res.status}: ${await res.text()}`);
      return (await res.json()) as { data?: { upload_url?: string; publish_id?: string } };
    },
    { label: 'tiktok-init' },
  );

  const uploadUrl = init.data?.upload_url;
  if (!uploadUrl) throw new Error('TikTok did not return an upload URL.');

  const { readFile } = await import('node:fs/promises');
  const body = await readFile(job.renderPath!);

  await withRetry(
    async () => {
      const res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Range': `bytes 0-${size - 1}/${size}`,
        },
        body,
      });
      if (!res.ok) throw new Error(`TikTok upload ${res.status}: ${await res.text()}`);
    },
    { label: 'tiktok-upload' },
  );

  return { url: `tiktok://draft/${init.data?.publish_id ?? 'unknown'}` };
}

/**
 * Instagram Reels via the Graph API. Two steps: create a container from a
 * publicly reachable URL, poll until Instagram has fetched it, then publish.
 *
 * Note the constraint: Instagram pulls the file from a URL, so the render has
 * to be hosted somewhere public first. See docs/SETUP.md.
 */
async function postToInstagram(job: Job): Promise<{ url?: string }> {
  const token = env('INSTAGRAM_ACCESS_TOKEN');
  const userId = env('INSTAGRAM_USER_ID');
  const publicUrl = env('PUBLIC_RENDER_BASE_URL');

  if (!token || !userId) throw new Error('INSTAGRAM_ACCESS_TOKEN / INSTAGRAM_USER_ID not set — skipped.');
  if (!publicUrl) {
    throw new Error(
      'Instagram fetches the video from a public URL. Set PUBLIC_RENDER_BASE_URL to where renders are hosted.',
    );
  }

  const videoUrl = `${publicUrl.replace(/\/$/, '')}/${job.id}.mp4`;
  const caption = `${job.script?.title ?? ''}\n\n${job.script?.tags.slice(0, 5).map((t) => `#${t}`).join(' ')}`;

  const container = await withRetry(
    async () => {
      const res = await fetch(`https://graph.facebook.com/v21.0/${userId}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          media_type: 'REELS',
          video_url: videoUrl,
          caption,
          access_token: token,
        }),
      });
      if (!res.ok) throw new Error(`Instagram container ${res.status}: ${await res.text()}`);
      return (await res.json()) as { id?: string };
    },
    { label: 'instagram-container' },
  );

  if (!container.id) throw new Error('Instagram did not return a container id.');

  // Instagram transcodes asynchronously; publishing too early returns an error.
  for (let i = 0; i < 20; i++) {
    await sleep(5000);
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${container.id}?fields=status_code&access_token=${token}`,
    );
    const status = (await res.json()) as { status_code?: string };
    if (status.status_code === 'FINISHED') break;
    if (status.status_code === 'ERROR') throw new Error('Instagram failed to process the video.');
    if (i === 19) throw new Error('Instagram processing timed out after 100s.');
  }

  const published = await withRetry(
    async () => {
      const res = await fetch(`https://graph.facebook.com/v21.0/${userId}/media_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ creation_id: container.id, access_token: token }),
      });
      if (!res.ok) throw new Error(`Instagram publish ${res.status}: ${await res.text()}`);
      return (await res.json()) as { id?: string };
    },
    { label: 'instagram-publish' },
  );

  return { url: `https://www.instagram.com/reel/${published.id ?? ''}` };
}
