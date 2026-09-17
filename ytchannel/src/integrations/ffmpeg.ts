import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Generous buffer: a 60s render with several filters produces a lot of stderr. */
const MAX_BUFFER = 32 * 1024 * 1024;

export async function ffmpeg(args: string[]): Promise<void> {
  try {
    await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
      maxBuffer: MAX_BUFFER,
    });
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new Error(`ffmpeg failed: ${e.stderr?.trim() || e.message}`);
  }
}

export async function probeDuration(path: string): Promise<number> {
  const { stdout } = await exec(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { maxBuffer: MAX_BUFFER },
  );
  const seconds = Number.parseFloat(stdout.trim());
  if (!Number.isFinite(seconds)) throw new Error(`Could not read duration of ${path}`);
  return seconds;
}

export async function assertFfmpegInstalled(): Promise<void> {
  try {
    await exec('ffmpeg', ['-version'], { maxBuffer: MAX_BUFFER });
  } catch {
    throw new Error(
      'ffmpeg is not installed or not on PATH. Install it:\n' +
        '  macOS:   brew install ffmpeg\n' +
        '  Ubuntu:  sudo apt-get install -y ffmpeg\n' +
        '  Windows: winget install Gyan.FFmpeg',
    );
  }
}

/** Escapes text for ffmpeg's drawtext filter, which is fussy about punctuation. */
export function escapeDrawText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "’")
    .replace(/%/g, '\\%')
    .replace(/,/g, '\\,')
    .replace(/\[/g, '\\[')
    .replace(/]/g, '\\]');
}
