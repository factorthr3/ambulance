import type { ChannelConfig } from '../../config/channel.config.ts';
import type { Idea, Script } from './types.ts';
import { askJson, claudeAvailable } from '../integrations/anthropic.ts';
import { log } from '../lib/logger.ts';

/**
 * Scriptwriter agent — turns an idea into a shootable script: voiceover,
 * on-screen visual direction, burned-in captions, metadata and a source list.
 *
 * The source list is not decoration. It is what lets the reviewer agent and a
 * human check the facts, and it is posted as the sources comment on upload.
 */

const SYSTEM = `You write short-form video scripts that respect the viewer.
Rules you never break:
- The hook states something concrete in the first sentence. Never "you won't believe".
- Every factual claim is true and attributable. If you are not sure, you cut the claim.
- Voiceover lines are short enough to say in one breath.
- Captions are 3-5 words, not a transcript.
- Visual directions describe a real, filmable or stock-findable shot, not an abstraction.`;

export async function writeScript(
  config: ChannelConfig,
  idea: Idea,
  revisionNotes: string[] = [],
): Promise<Script> {
  const series = config.series.find((s) => s.id === idea.seriesId) ?? config.series[0]!;

  if (!claudeAvailable()) {
    log.warn('No ANTHROPIC_API_KEY — scriptwriter is using a template script.');
    return templateScript(config, idea, series.targetSeconds);
  }

  const beatCount = Math.max(3, Math.round(series.targetSeconds / 9));

  const script = await askJson<Script>({
    system: SYSTEM,
    label: 'scriptwriter',
    maxTokens: 3000,
    user: `Channel: ${config.channelName}
Editorial voice: ${config.voice}
Series: ${series.name} — ${series.premise}
Target length: ${series.targetSeconds} seconds (hard maximum ${config.video.maxSeconds}).
Audience setting: ${config.audience === 'made_for_kids' ? 'children — keep vocabulary simple and concrete' : 'general adult audience, family-safe'}

Idea:
- Title: ${idea.workingTitle}
- Angle: ${idea.angle}
- Why it hooks: ${idea.hookRationale}
- Fact basis: ${idea.factBasis}

Content rules (breaking any of these fails review):
${config.contentRules.map((r) => `- ${r}`).join('\n')}
${
  revisionNotes.length
    ? `\nThe previous draft was rejected. Fix these specifically:\n${revisionNotes.map((n) => `- ${n}`).join('\n')}`
    : ''
}

Write the script as ${beatCount} body beats plus a hook and an outro.
Total voiceover must be speakable in about ${series.targetSeconds} seconds (roughly ${Math.round(series.targetSeconds * 2.6)} words).

Return JSON only:
{
  "title": "final title, <= 70 chars, no emoji, no all-caps",
  "hook": {"vo":"...","visual":"...","caption":"..."},
  "beats": [{"vo":"...","visual":"...","caption":"..."}],
  "outro": {"vo":"...","visual":"...","caption":"..."},
  "description": "2-3 sentences, no hashtag spam",
  "tags": ["8-12 lowercase tags"],
  "sources": [{"claim":"the specific claim","source":"where it comes from"}]
}`,
  });

  script.beats = script.beats ?? [];
  script.tags = [...new Set([...(script.tags ?? []), ...config.publishing.baseTags])].slice(0, 15);

  log.step('writer', `"${script.title}" — ${script.beats.length + 2} beats, ~${wordCount(script)} words`);
  return script;
}

export function wordCount(script: Script): number {
  return allBeats(script)
    .map((b) => b.vo.split(/\s+/).length)
    .reduce((a, b) => a + b, 0);
}

export function allBeats(script: Script) {
  return [script.hook, ...script.beats, script.outro];
}

/** Estimated speech duration at a natural short-form pace (~2.6 words/sec). */
export function estimateSeconds(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1.2, words / 2.6);
}

function templateScript(config: ChannelConfig, idea: Idea, target: number): Script {
  return {
    title: idea.workingTitle,
    hook: {
      vo: `${idea.angle.split('.')[0]}.`,
      visual: 'Close-up establishing shot of the subject',
      caption: 'Here is why',
    },
    beats: [
      { vo: idea.angle, visual: 'Illustrative macro shot', caption: 'The mechanism' },
      { vo: `The reason comes down to ${idea.factBasis}.`, visual: 'Diagram-style supporting shot', caption: 'The cause' },
    ],
    outro: {
      vo: 'Now you know what to look for.',
      visual: 'Wide calm closing shot',
      caption: 'Now you know',
    },
    description: `${idea.angle}${config.publishing.descriptionFooter}`,
    tags: config.publishing.baseTags,
    sources: [{ claim: idea.angle, source: idea.factBasis }],
  };
}
