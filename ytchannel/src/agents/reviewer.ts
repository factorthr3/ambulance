import type { ChannelConfig } from '../../config/channel.config.ts';
import type { ReviewResult, Script } from './types.ts';
import { askJson, claudeAvailable } from '../integrations/anthropic.ts';
import { allBeats, estimateSeconds, wordCount } from './scriptwriter.ts';
import { log } from '../lib/logger.ts';

/**
 * Reviewer agent — the quality and policy gate. Nothing renders until this
 * passes, because a render is the expensive step and an upload is the one you
 * cannot take back.
 *
 * Deterministic checks run first and cannot be talked out of by a model.
 */

export const MIN_QUALITY_SCORE = 70;

const SYSTEM = `You are a strict editorial reviewer for a short-form video channel.
Your job is to catch problems before publication: factual claims that are wrong,
unverifiable or invented; policy risk; clickbait the script does not pay off;
and writing that is simply boring. You are hard to please. A script that is
merely inoffensive is not a pass — it must be worth someone's minute.`;

export async function reviewScript(config: ChannelConfig, script: Script): Promise<ReviewResult> {
  const violations: string[] = [];
  const notes: string[] = [];

  // --- Deterministic checks -------------------------------------------------
  const spoken = allBeats(script).map((b) => b.vo).join(' ');
  const seconds = estimateSeconds(spoken);

  if (seconds > config.video.maxSeconds) {
    violations.push(
      `Script runs ~${seconds.toFixed(0)}s, over the ${config.video.maxSeconds}s limit (${wordCount(script)} words). Cut it down.`,
    );
  }
  if (seconds < 12) {
    violations.push(`Script is only ~${seconds.toFixed(0)}s — too thin to hold a viewer.`);
  }
  if (!script.title || script.title.length > 80) {
    violations.push('Title is missing or longer than 80 characters.');
  }
  if (/\b(you won'?t believe|shocking|insane|gone wrong|doctors hate)\b/i.test(script.title)) {
    violations.push(`Title uses banned clickbait phrasing: "${script.title}"`);
  }
  if (!script.sources || script.sources.length === 0) {
    violations.push('No sources listed — every factual claim needs an attributable basis.');
  }
  for (const beat of allBeats(script)) {
    if (!beat.vo?.trim()) violations.push('A beat has empty voiceover.');
    if (!beat.visual?.trim()) violations.push(`Beat "${beat.caption}" has no visual direction.`);
    if (beat.caption && beat.caption.split(/\s+/).length > 7) {
      notes.push(`Caption "${beat.caption}" is too long to read on screen.`);
    }
  }

  // --- Model review ---------------------------------------------------------
  if (!claudeAvailable()) {
    log.warn('No ANTHROPIC_API_KEY — reviewer ran deterministic checks only.');
    return {
      approved: violations.length === 0,
      violations,
      notes: [...notes, 'Model review skipped: no API key configured.'],
      qualityScore: violations.length === 0 ? MIN_QUALITY_SCORE : 0,
    };
  }

  const modelReview = await askJson<{
    violations: string[];
    notes: string[];
    qualityScore: number;
    factCheck: { claim: string; verdict: 'sound' | 'doubtful' | 'wrong'; comment: string }[];
  }>({
    system: SYSTEM,
    label: 'reviewer',
    maxTokens: 2000,
    user: `Content rules — any breach is a violation:
${config.contentRules.map((r) => `- ${r}`).join('\n')}
${
  config.audience === 'made_for_kids'
    ? '\nThis channel is declared MADE FOR KIDS. Apply child-audience standards: no scary imagery, no complex vocabulary, nothing commercial aimed at children.'
    : '\nThis channel is family-safe but aimed at a general adult audience.'
}

Script under review:
${JSON.stringify(script, null, 2)}

Fact-check every claim in the voiceover against your own knowledge. Mark anything
you cannot stand behind as "doubtful" or "wrong" and add it to violations.

Return JSON only:
{"violations":["blocking problems, empty array if none"],
 "notes":["non-blocking improvements"],
 "qualityScore": 0-100,
 "factCheck":[{"claim":"...","verdict":"sound|doubtful|wrong","comment":"..."}]}`,
  });

  for (const f of modelReview.factCheck ?? []) {
    if (f.verdict !== 'sound') {
      violations.push(`Fact-check (${f.verdict}): "${f.claim}" — ${f.comment}`);
    }
  }
  violations.push(...(modelReview.violations ?? []));
  notes.push(...(modelReview.notes ?? []));

  const qualityScore = modelReview.qualityScore ?? 0;
  if (qualityScore < MIN_QUALITY_SCORE) {
    violations.push(`Quality score ${qualityScore} is below the ${MIN_QUALITY_SCORE} threshold.`);
  }

  const approved = violations.length === 0;
  log.step('reviewer', approved ? `passed (score ${qualityScore})` : `rejected: ${violations.length} violation(s)`);

  return { approved, violations, notes, qualityScore };
}
