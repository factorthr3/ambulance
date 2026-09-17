import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Script, VoiceTrack } from './types.ts';
import { allBeats, estimateSeconds } from './scriptwriter.ts';
import { synthesise, activeProvider } from '../integrations/tts.ts';
import { ffmpeg, probeDuration } from '../integrations/ffmpeg.ts';
import { log } from '../lib/logger.ts';

/**
 * Voice agent — renders the voiceover.
 *
 * Each beat is synthesised separately rather than as one block. That costs a
 * few extra API calls and buys exact per-beat timings, which is what lets the
 * editor cut the picture and the captions on the voice instead of guessing.
 */

const GAP_SECONDS = 0.18;

export async function recordVoice(script: Script, workDir: string): Promise<VoiceTrack> {
  const dir = join(workDir, 'audio');
  await mkdir(dir, { recursive: true });

  const beats = allBeats(script);
  const segments: VoiceTrack['segments'] = [];
  const parts: string[] = [];

  let cursor = 0;
  for (const [i, beat] of beats.entries()) {
    const path = join(dir, `beat-${String(i).padStart(2, '0')}.mp3`);
    const duration = await synthesise(beat.vo, path, estimateSeconds(beat.vo));
    parts.push(path);
    segments.push({ index: i, startSeconds: cursor, endSeconds: cursor + duration });
    cursor += duration + GAP_SECONDS;
  }

  const audioPath = join(dir, 'voiceover.mp3');
  await concatWithGaps(parts, audioPath);
  const durationSeconds = await probeDuration(audioPath);

  log.step('voice', `${beats.length} segments via ${activeProvider()}, ${durationSeconds.toFixed(1)}s total`);
  return { audioPath, durationSeconds, segments };
}

/**
 * Concatenate the beat files with a short pause between each. The pause is
 * what stops the voiceover sounding like it is being read off a card.
 */
async function concatWithGaps(parts: string[], outPath: string): Promise<void> {
  const inputs = parts.flatMap((p) => ['-i', p]);
  // Pad each input with trailing silence, then concatenate the padded streams.
  const filters = parts
    .map((_, i) => `[${i}:a]apad=pad_dur=${GAP_SECONDS}[a${i}]`)
    .join(';');
  const chain = parts.map((_, i) => `[a${i}]`).join('');

  await ffmpeg([
    ...inputs,
    '-filter_complex',
    `${filters};${chain}concat=n=${parts.length}:v=0:a=1[out]`,
    '-map', '[out]',
    '-c:a', 'libmp3lame',
    '-q:a', '3',
    outPath,
  ]);
}
