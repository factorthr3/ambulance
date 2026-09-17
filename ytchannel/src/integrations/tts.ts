import { writeFile } from 'node:fs/promises';
import { env } from '../lib/env.ts';
import { withRetry } from '../lib/retry.ts';
import { ffmpeg, probeDuration } from './ffmpeg.ts';
import { log } from '../lib/logger.ts';

/**
 * Text to speech. Three providers behind one function so the pipeline is
 * runnable before you have paid for anything: `mock` synthesises silence of
 * the right length, which still produces a real, correctly-timed video.
 */

export type TtsProvider = 'mock' | 'elevenlabs' | 'openai';

export function activeProvider(): TtsProvider {
  const p = (env('TTS_PROVIDER') ?? 'mock') as TtsProvider;
  if (p === 'elevenlabs' && !env('ELEVENLABS_API_KEY')) {
    log.warn('TTS_PROVIDER=elevenlabs but ELEVENLABS_API_KEY is missing — falling back to mock.');
    return 'mock';
  }
  if (p === 'openai' && !env('OPENAI_API_KEY')) {
    log.warn('TTS_PROVIDER=openai but OPENAI_API_KEY is missing — falling back to mock.');
    return 'mock';
  }
  return p;
}

/** Synthesise `text` to `outPath` (mp3) and return its real duration. */
export async function synthesise(text: string, outPath: string, estimatedSeconds: number): Promise<number> {
  switch (activeProvider()) {
    case 'elevenlabs':
      await elevenLabs(text, outPath);
      break;
    case 'openai':
      await openAi(text, outPath);
      break;
    default:
      await silence(outPath, estimatedSeconds);
  }
  return probeDuration(outPath);
}

async function elevenLabs(text: string, outPath: string): Promise<void> {
  const key = env('ELEVENLABS_API_KEY')!;
  const voice = env('ELEVENLABS_VOICE_ID') ?? '21m00Tcm4TlvDq8ikWAM';

  const buf = await withRetry(
    async () => {
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}`, {
        method: 'POST',
        headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          model_id: 'eleven_multilingual_v2',
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
      });
      if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${await res.text()}`);
      return Buffer.from(await res.arrayBuffer());
    },
    { label: 'elevenlabs-tts' },
  );

  await writeFile(outPath, buf);
}

async function openAi(text: string, outPath: string): Promise<void> {
  const key = env('OPENAI_API_KEY')!;
  const voice = env('OPENAI_TTS_VOICE') ?? 'onyx';

  const buf = await withRetry(
    async () => {
      const res = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice, input: text, response_format: 'mp3' }),
      });
      if (!res.ok) throw new Error(`OpenAI TTS ${res.status}: ${await res.text()}`);
      return Buffer.from(await res.arrayBuffer());
    },
    { label: 'openai-tts' },
  );

  await writeFile(outPath, buf);
}

/** Correctly-timed silence, so mock runs still yield a watchable cut. */
async function silence(outPath: string, seconds: number): Promise<void> {
  await ffmpeg([
    '-f', 'lavfi',
    '-i', 'anullsrc=channel_layout=mono:sample_rate=44100',
    '-t', seconds.toFixed(2),
    '-c:a', 'libmp3lame',
    '-q:a', '9',
    outPath,
  ]);
}
