import Anthropic from '@anthropic-ai/sdk';
import { env } from '../lib/env.ts';
import { withRetry } from '../lib/retry.ts';
import { log } from '../lib/logger.ts';

let client: Anthropic | null = null;

export function claudeAvailable(): boolean {
  return env('ANTHROPIC_API_KEY') !== undefined;
}

function getClient(): Anthropic {
  if (!client) {
    client = new Anthropic({ apiKey: env('ANTHROPIC_API_KEY')! });
  }
  return client;
}

export interface AskOptions {
  system: string;
  user: string;
  maxTokens?: number;
  /** Seeds the assistant turn to force the reply to open as raw JSON. */
  prefill?: string;
  label?: string;
}

/** Plain text completion. */
export async function ask(opts: AskOptions): Promise<string> {
  const model = env('ANTHROPIC_MODEL') ?? 'claude-sonnet-5';
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: opts.user }];
  if (opts.prefill) messages.push({ role: 'assistant', content: opts.prefill });

  const res = await withRetry(
    () =>
      getClient().messages.create({
        model,
        max_tokens: opts.maxTokens ?? 2000,
        system: opts.system,
        messages,
      }),
    { label: opts.label ?? 'anthropic' },
  );

  const text = res.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');

  return opts.prefill ? opts.prefill + text : text;
}

/**
 * JSON completion. Prefills `{` so the model cannot open with prose, then
 * trims anything after the closing brace.
 */
export async function askJson<T>(opts: Omit<AskOptions, 'prefill'>): Promise<T> {
  const raw = await ask({ ...opts, prefill: '{' });
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1) {
    log.error('Model did not return JSON', raw.slice(0, 500));
    throw new Error('Expected JSON from model, got prose.');
  }
  return JSON.parse(raw.slice(start, end + 1)) as T;
}
