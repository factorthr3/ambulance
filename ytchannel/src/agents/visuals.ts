import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChannelConfig } from '../../config/channel.config.ts';
import type { Script, VisualAsset } from './types.ts';
import { allBeats } from './scriptwriter.ts';
import { sourceVisual, activeProvider } from '../integrations/images.ts';
import { log } from '../lib/logger.ts';

/**
 * Visuals agent — sources one clip or frame per beat from the script's
 * visual direction.
 *
 * A failure here is never fatal: if a provider has nothing for a beat we fall
 * back to a generated card rather than abandoning a job that is otherwise
 * finished. A slightly plain beat beats a dead pipeline.
 */

export async function sourceVisuals(
  config: ChannelConfig,
  script: Script,
  workDir: string,
): Promise<VisualAsset[]> {
  const dir = join(workDir, 'visuals');
  await mkdir(dir, { recursive: true });

  const beats = allBeats(script);
  const assets: VisualAsset[] = [];

  for (const [i, beat] of beats.entries()) {
    const base = join(dir, `beat-${String(i).padStart(2, '0')}`);
    try {
      const v = await sourceVisual(beat.visual, base, i, {
        width: config.video.width,
        height: config.video.height,
      });
      assets.push({ beatIndex: i, path: v.path, kind: v.kind, attribution: v.attribution });
    } catch (err) {
      log.warn(`Visual for beat ${i} failed (${String(err)}) — using a generated card.`);
      const fallback = await sourceVisualFallback(base, i, config);
      assets.push(fallback);
    }
  }

  log.step('visuals', `${assets.length} asset(s) via ${activeProvider()}`);
  return assets;
}

async function sourceVisualFallback(
  base: string,
  index: number,
  config: ChannelConfig,
): Promise<VisualAsset> {
  const previous = process.env['VISUALS_PROVIDER'];
  process.env['VISUALS_PROVIDER'] = 'mock';
  try {
    const v = await sourceVisual('fallback card', base, index, {
      width: config.video.width,
      height: config.video.height,
    });
    return { beatIndex: index, path: v.path, kind: v.kind, attribution: v.attribution };
  } finally {
    if (previous === undefined) delete process.env['VISUALS_PROVIDER'];
    else process.env['VISUALS_PROVIDER'] = previous;
  }
}
