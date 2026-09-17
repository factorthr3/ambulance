import { writeFile } from 'node:fs/promises';
import { env } from '../lib/env.ts';
import { withRetry } from '../lib/retry.ts';
import { ffmpeg } from './ffmpeg.ts';
import { log } from '../lib/logger.ts';

/**
 * Visual sourcing. Every provider returns a local file plus an attribution
 * string, because the licence audit trail is what protects the channel if a
 * copyright claim ever lands.
 */

export type VisualsProvider = 'mock' | 'pexels' | 'fal';

export interface SourcedVisual {
  path: string;
  kind: 'image' | 'video';
  attribution: string;
}

export function activeProvider(): VisualsProvider {
  const p = (env('VISUALS_PROVIDER') ?? 'mock') as VisualsProvider;
  if (p === 'pexels' && !env('PEXELS_API_KEY')) {
    log.warn('VISUALS_PROVIDER=pexels but PEXELS_API_KEY is missing — falling back to mock.');
    return 'mock';
  }
  if (p === 'fal' && !env('FAL_API_KEY')) {
    log.warn('VISUALS_PROVIDER=fal but FAL_API_KEY is missing — falling back to mock.');
    return 'mock';
  }
  return p;
}

export async function sourceVisual(
  prompt: string,
  outBase: string,
  index: number,
  size: { width: number; height: number },
): Promise<SourcedVisual> {
  switch (activeProvider()) {
    case 'pexels':
      return pexels(prompt, outBase, size);
    case 'fal':
      return fal(prompt, outBase);
    default:
      return gradientCard(outBase, index, size);
  }
}

/**
 * Pexels stock video. Free API key, and the licence allows commercial use
 * without attribution — we record it anyway.
 */
async function pexels(
  prompt: string,
  outBase: string,
  size: { width: number; height: number },
): Promise<SourcedVisual> {
  const key = env('PEXELS_API_KEY')!;
  const query = encodeURIComponent(keywords(prompt));

  const data = await withRetry(
    async () => {
      const res = await fetch(
        `https://api.pexels.com/videos/search?query=${query}&orientation=portrait&size=medium&per_page=5`,
        { headers: { Authorization: key } },
      );
      if (!res.ok) throw new Error(`Pexels ${res.status}: ${await res.text()}`);
      return (await res.json()) as PexelsResponse;
    },
    { label: 'pexels-search' },
  );

  const video = data.videos?.[0];
  if (!video) {
    log.warn(`Pexels had no portrait footage for "${keywords(prompt)}" — using a generated card.`);
    return gradientCard(outBase, 0, size);
  }

  // Prefer the smallest file at or above the target width; saves bandwidth
  // without sacrificing the vertical resolution we actually render at.
  const file =
    video.video_files
      .filter((f) => f.width >= size.width)
      .sort((a, b) => a.width - b.width)[0] ?? video.video_files[0]!;

  const buf = await withRetry(
    async () => {
      const res = await fetch(file.link);
      if (!res.ok) throw new Error(`Pexels download ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    },
    { label: 'pexels-download' },
  );

  const path = `${outBase}.mp4`;
  await writeFile(path, buf);
  return {
    path,
    kind: 'video',
    attribution: `Pexels — "${video.user.name}" (${video.url}), Pexels Licence`,
  };
}

/** fal.ai image generation. Generated frames, no stock licence questions. */
async function fal(prompt: string, outBase: string): Promise<SourcedVisual> {
  const key = env('FAL_API_KEY')!;

  const result = await withRetry(
    async () => {
      const res = await fetch('https://fal.run/fal-ai/flux/schnell', {
        method: 'POST',
        headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: `${prompt}. Cinematic vertical photograph, natural light, shallow depth of field, no text, no watermark.`,
          image_size: 'portrait_16_9',
          num_images: 1,
        }),
      });
      if (!res.ok) throw new Error(`fal ${res.status}: ${await res.text()}`);
      return (await res.json()) as { images: { url: string }[] };
    },
    { label: 'fal-generate' },
  );

  const url = result.images?.[0]?.url;
  if (!url) throw new Error('fal returned no image.');

  const buf = await withRetry(
    async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`fal download ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    },
    { label: 'fal-download' },
  );

  const path = `${outBase}.jpg`;
  await writeFile(path, buf);
  return { path, kind: 'image', attribution: 'Generated with FLUX schnell via fal.ai' };
}

/** Offline placeholder so a keyless run still produces a real video. */
async function gradientCard(
  outBase: string,
  index: number,
  size: { width: number; height: number },
): Promise<SourcedVisual> {
  const palette = ['0x1b2a4a', '0x2d1b4a', '0x1b4a3c', '0x4a2d1b', '0x3c1b4a', '0x1b3c4a'];
  const colour = palette[index % palette.length]!;
  const path = `${outBase}.png`;

  await ffmpeg([
    '-f', 'lavfi',
    '-i', `color=c=${colour}:s=${size.width}x${size.height}`,
    '-vf', `vignette=PI/4,noise=alls=8:allf=t`,
    '-frames:v', '1',
    path,
  ]);

  return { path, kind: 'image', attribution: 'Generated placeholder card (mock provider)' };
}

/** Stock search works on nouns, not on shot descriptions. */
function keywords(prompt: string): string {
  const stop = new Set([
    'a', 'an', 'the', 'of', 'in', 'on', 'with', 'shot', 'close', 'up', 'closeup',
    'wide', 'macro', 'view', 'showing', 'style', 'cinematic', 'footage', 'and', 'to',
  ]);
  return prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stop.has(w))
    .slice(0, 4)
    .join(' ');
}

interface PexelsResponse {
  videos?: {
    url: string;
    user: { name: string };
    video_files: { link: string; width: number; height: number }[];
  }[];
}
