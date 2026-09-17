import type { ChannelConfig } from '../../config/channel.config.ts';
import type { Idea } from './types.ts';
import { askJson, claudeAvailable } from '../integrations/anthropic.ts';
import { log } from '../lib/logger.ts';

/**
 * Researcher agent — decides what the next video is about.
 *
 * It is given the titles already made so the channel builds a catalogue
 * instead of circling the same three ideas, which is both a quality problem
 * and the thing that gets a channel flagged as mass-produced.
 */

const SYSTEM = `You are the commissioning editor for a short-form video channel.
You pick ideas that earn a watch on their own merit. You reject anything that is
a rehash of an idea the channel has already covered, anything whose "surprising
fact" is a myth, and anything that cannot be explained honestly in under a minute.
You only propose ideas whose facts you are confident are true and checkable.`;

export async function generateIdeas(
  config: ChannelConfig,
  count: number,
  alreadyCovered: string[],
): Promise<Idea[]> {
  if (!claudeAvailable()) {
    log.warn('No ANTHROPIC_API_KEY — researcher is using built-in fallback ideas.');
    return fallbackIdeas(config, count, alreadyCovered);
  }

  const seriesBrief = config.series
    .map(
      (s) =>
        `- id: ${s.id}\n  name: ${s.name}\n  premise: ${s.premise}\n  examples: ${s.exampleTitles.join('; ')}`,
    )
    .join('\n');

  const result = await askJson<{ ideas: Idea[] }>({
    system: SYSTEM,
    label: 'researcher',
    maxTokens: 2000,
    user: `Channel: ${config.channelName}
Niche: ${config.niche}
Editorial voice: ${config.voice}

Series formats available:
${seriesBrief}

Content rules that ideas must respect:
${config.contentRules.map((r) => `- ${r}`).join('\n')}

Already covered (do NOT repeat or paraphrase these):
${alreadyCovered.length ? alreadyCovered.map((t) => `- ${t}`).join('\n') : '- (nothing yet)'}

Propose exactly ${count} new ideas. Return JSON only:
{"ideas":[{"seriesId":"<one of the ids above>","workingTitle":"<= 60 chars, plain, no clickbait","angle":"the specific thing the short explains, one sentence","hookRationale":"why a scrolling viewer stops for this","factBasis":"the real mechanism or source area the facts come from"}]}`,
  });

  const ideas = (result.ideas ?? []).slice(0, count);
  if (ideas.length === 0) throw new Error('Researcher returned no ideas.');

  // Guard against the model inventing a series id.
  const validIds = new Set(config.series.map((s) => s.id));
  for (const idea of ideas) {
    if (!validIds.has(idea.seriesId)) {
      idea.seriesId = config.series[0]!.id;
    }
  }

  log.step('researcher', `proposed ${ideas.length} idea(s): ${ideas.map((i) => i.workingTitle).join(' | ')}`);
  return ideas;
}

/** Used when no API key is configured, so the pipeline is still runnable. */
function fallbackIdeas(config: ChannelConfig, count: number, covered: string[]): Idea[] {
  const seed: Idea[] = [
    {
      seriesId: config.series[0]?.id ?? 'why-does',
      workingTitle: 'Why your voice sounds wrong on a recording',
      angle:
        'You normally hear your own voice through bone conduction, which adds low frequencies a microphone never captures.',
      hookRationale: 'Almost everyone has had this exact experience and never learned the reason.',
      factBasis: 'Bone conduction versus air conduction in human hearing.',
    },
    {
      seriesId: config.series[0]?.id ?? 'why-does',
      workingTitle: 'Why cut onions make you cry',
      angle:
        'Damaged onion cells release an enzyme that forms a volatile sulphur compound, which irritates the eye on contact.',
      hookRationale: 'A daily annoyance with a genuinely specific chemical answer.',
      factBasis: 'Lachrymatory-factor synthase and syn-propanethial-S-oxide.',
    },
    {
      seriesId: config.series[1]?.id ?? 'tiny-giants',
      workingTitle: 'The shrimp that punches like a bullet',
      angle:
        'The mantis shrimp accelerates its club fast enough to boil the water around it, producing a second shockwave.',
      hookRationale: 'The scale mismatch between the animal and the force is immediately arresting.',
      factBasis: 'Cavitation bubbles produced by mantis shrimp strikes.',
    },
  ];

  const lower = covered.map((c) => c.toLowerCase());
  return seed.filter((i) => !lower.includes(i.workingTitle.toLowerCase())).slice(0, count);
}
