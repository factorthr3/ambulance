import { mkdir, access, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { ChannelConfig } from '../../config/channel.config.ts';
import type { Script, VisualAsset, VoiceTrack } from './types.ts';
import { allBeats } from './scriptwriter.ts';
import { ffmpeg, escapeDrawText, probeDuration } from '../integrations/ffmpeg.ts';
import { log } from '../lib/logger.ts';

/**
 * Editor agent — assembles the finished vertical video.
 *
 * Per beat: normalise the source to exactly the beat's voiceover duration at
 * 1080x1920, add a slow push so a still never looks like a still, burn in the
 * caption. Then concatenate the beats and mux the voiceover over the top.
 *
 * Every beat clip is encoded with identical parameters so the concat demuxer
 * can join them without a second full re-encode.
 */

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  '/System/Library/Fonts/Helvetica.ttc',
  'C:/Windows/Fonts/arialbd.ttf',
];

let cachedFont: string | null | undefined;

async function resolveFont(): Promise<string | null> {
  if (cachedFont !== undefined) return cachedFont;
  for (const candidate of FONT_CANDIDATES) {
    try {
      await access(candidate);
      cachedFont = candidate;
      return cachedFont;
    } catch {
      // try the next candidate
    }
  }
  log.warn('No bundled font found — captions will use fontconfig default.');
  cachedFont = null;
  return cachedFont;
}

export async function renderVideo(
  config: ChannelConfig,
  script: Script,
  voice: VoiceTrack,
  visuals: VisualAsset[],
  workDir: string,
  jobId: string,
): Promise<{ videoPath: string; thumbnailPath: string }> {
  const dir = join(workDir, 'render');
  await mkdir(dir, { recursive: true });

  const beats = allBeats(script);
  const { width, height, fps } = config.video;
  const font = await resolveFont();

  const clipPaths: string[] = [];

  for (const [i, beat] of beats.entries()) {
    const segment = voice.segments[i];
    const asset = visuals.find((v) => v.beatIndex === i);
    if (!segment || !asset) throw new Error(`Beat ${i} is missing audio timing or a visual.`);

    // Hold the picture slightly past the voice so cuts do not clip the tail.
    const duration = Math.max(1.2, segment.endSeconds - segment.startSeconds + 0.3);
    const clipPath = join(dir, `clip-${String(i).padStart(2, '0')}.mp4`);

    await renderBeat({
      asset,
      caption: beat.caption,
      duration,
      width,
      height,
      fps,
      font,
      outPath: clipPath,
      isHook: i === 0,
    });

    clipPaths.push(clipPath);
  }

  const silentPath = join(dir, 'silent.mp4');
  await concatClips(clipPaths, silentPath, dir);

  const videoPath = join(workDir, `${jobId}.mp4`);
  await muxAudio(silentPath, voice.audioPath, videoPath);

  const thumbnailPath = join(workDir, `${jobId}-thumb.jpg`);
  await grabThumbnail(videoPath, thumbnailPath);

  const finalDuration = await probeDuration(videoPath);
  if (finalDuration > config.video.maxSeconds) {
    log.warn(
      `Render is ${finalDuration.toFixed(1)}s, over the ${config.video.maxSeconds}s target. ` +
        'Tighten the script length in config to keep Shorts eligibility.',
    );
  }

  log.step('editor', `rendered ${videoPath} (${finalDuration.toFixed(1)}s)`);
  return { videoPath, thumbnailPath };
}

interface BeatRender {
  asset: VisualAsset;
  caption: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  font: string | null;
  outPath: string;
  isHook: boolean;
}

async function renderBeat(opts: BeatRender): Promise<void> {
  const { asset, duration, width, height, fps, outPath } = opts;

  // Fill the frame, cropping the overflow rather than letterboxing.
  const fill = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`;

  const input: string[] =
    asset.kind === 'image'
      ? ['-loop', '1', '-t', duration.toFixed(2), '-i', asset.path]
      : ['-stream_loop', '-1', '-t', duration.toFixed(2), '-i', asset.path];

  // A slow push keeps a still frame alive; video sources already move.
  const motion =
    asset.kind === 'image'
      ? `,zoompan=z='min(zoom+0.0009,1.12)':d=${Math.ceil(duration * fps)}:s=${width}x${height}:fps=${fps}`
      : '';

  const filters = [`${fill}${motion}`, `fps=${fps}`, caption(opts)].filter(Boolean).join(',');

  await ffmpeg([
    ...input,
    '-vf', filters,
    '-an',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '21',
    '-pix_fmt', 'yuv420p',
    '-r', String(fps),
    '-t', duration.toFixed(2),
    outPath,
  ]);
}

/** Burned-in caption with a dark plate behind it, so it reads on any footage. */
function caption(opts: BeatRender): string {
  const { caption: text, font, height, isHook } = opts;
  if (!text?.trim()) return '';

  const fontSize = isHook ? 84 : 72;
  const fontRef = font ? `fontfile=${font}` : 'font=Sans';

  return [
    `drawtext=${fontRef}`,
    `text='${escapeDrawText(text.toUpperCase())}'`,
    `fontcolor=white`,
    `fontsize=${fontSize}`,
    `line_spacing=12`,
    `box=1`,
    `boxcolor=black@0.55`,
    `boxborderw=28`,
    `x=(w-text_w)/2`,
    // Sits above the platform UI, which eats roughly the bottom fifth.
    `y=${Math.round(height * 0.72)}`,
  ].join(':');
}

/** Concat demuxer — fast, because every clip already shares an encoding. */
async function concatClips(clips: string[], outPath: string, dir: string): Promise<void> {
  const listPath = join(dir, 'concat.txt');
  // The demuxer resolves entries relative to the list file, so absolute paths
  // are the only ones that survive being written into a subdirectory.
  const entries = clips.map((c) => `file '${resolve(c).replace(/'/g, "'\\''")}'`).join('\n');
  await writeFile(listPath, entries, 'utf8');

  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outPath]);
}

async function muxAudio(videoPath: string, audioPath: string, outPath: string): Promise<void> {
  await ffmpeg([
    '-i', videoPath,
    '-i', audioPath,
    '-c:v', 'copy',
    '-c:a', 'aac',
    '-b:a', '192k',
    // End on whichever track finishes first: no trailing silence, no black tail.
    '-shortest',
    '-movflags', '+faststart',
    outPath,
  ]);
}

async function grabThumbnail(videoPath: string, outPath: string): Promise<void> {
  await ffmpeg(['-i', videoPath, '-ss', '00:00:01', '-frames:v', '1', '-q:v', '2', outPath]);
}
