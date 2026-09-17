/**
 * The channel's identity and operating rules. Every agent reads from here,
 * so changing the niche is a config edit, not a code edit.
 *
 * Read docs/PLAYBOOK.md before changing `audience` — it is the single setting
 * with the largest effect on revenue.
 */

export type Audience = 'general' | 'made_for_kids';

export interface SeriesFormat {
  /** Short slug used in filenames and analytics grouping. */
  id: string;
  name: string;
  /** Given to the writer agent as the structural brief. */
  premise: string;
  /** Concrete example titles — the writer copies the shape, not the words. */
  exampleTitles: string[];
  targetSeconds: number;
}

export interface ChannelConfig {
  channelName: string;
  handle: string;

  /**
   * 'general' keeps the channel outside COPPA's "made for kids" bucket, which
   * is what keeps personalised ads (and therefore most of the revenue) on.
   * 'made_for_kids' is legally required if the content's actual audience is
   * children — it sets selfDeclaredMadeForKids on upload and accepts the
   * much lower RPM. Do not set 'general' on content aimed at under-13s.
   */
  audience: Audience;

  niche: string;
  /** One paragraph the writer agent uses to keep a consistent editorial voice. */
  voice: string;
  series: SeriesFormat[];

  /** Hard content rules enforced by the reviewer agent before anything renders. */
  contentRules: string[];

  video: {
    width: number;
    height: number;
    fps: number;
    /** Shorts must be <= 180s. Keep well under for retention. */
    maxSeconds: number;
  };

  publishing: {
    /** Videos per pipeline run. Volume without quality gets the channel buried. */
    perRun: number;
    /**
     * Stop the pipeline before upload and wait for `npm run approve <id>`.
     * Strongly recommended: a human in the loop is both the quality floor and
     * the thing that keeps the channel on the right side of YouTube's
     * inauthentic-content rules. See docs/POLICY.md.
     */
    requireHumanApproval: boolean;
    /** 'public' | 'unlisted' | 'private' — start private until you trust it. */
    privacyStatus: 'public' | 'unlisted' | 'private';
    baseTags: string[];
    /** Appended to every description. Put affiliate/disclosure lines here. */
    descriptionFooter: string;
  };

  distribution: {
    tiktok: boolean;
    instagram: boolean;
  };
}

export const channelConfig: ChannelConfig = {
  channelName: 'Tiny Wonders',
  handle: '@tinywonders',

  // General audience by default. This is deliberate — see docs/PLAYBOOK.md,
  // "The kids-content revenue trap".
  audience: 'general',

  niche:
    'Short, warm, genuinely surprising explanations of the natural world — ' +
    'animals, weather, space, the human body. Family-safe and watchable with ' +
    'a child in the room, but written for the adult holding the phone.',

  voice:
    'Curious, warm and precise. Speaks to an intelligent adult, never talks ' +
    'down. Facts are real and checkable — no invented statistics, no ' +
    '"scientists say" without a specific referent. Sentences are short enough ' +
    'to say out loud in one breath. Never uses clickbait phrasing it cannot ' +
    'pay off within five seconds.',

  series: [
    {
      id: 'why-does',
      name: 'Why Does That Happen?',
      premise:
        'Open on an everyday observation the viewer has seen but never ' +
        'questioned, then deliver the real mechanism behind it in three beats.',
      exampleTitles: [
        'Why cats knock things off tables',
        'Why the sky turns red before a storm',
        'Why your voice sounds wrong on a recording',
      ],
      targetSeconds: 42,
    },
    {
      id: 'tiny-giants',
      name: 'Tiny Giants',
      premise:
        'One small animal, one genuinely outsized capability, explained with ' +
        'the number that makes it land.',
      exampleTitles: [
        'The shrimp that punches at the speed of a bullet',
        'The bird that sleeps mid-flight',
        'The ant that farms fungus underground',
      ],
      targetSeconds: 38,
    },
  ],

  contentRules: [
    'Every factual claim must be one a reasonable editor could verify. No invented statistics, dates, or study citations.',
    'No medical, legal or financial advice of any kind.',
    'Nothing frightening, gory, or distressing — this has to be safe to autoplay near a child.',
    'No copyrighted characters, music, footage or brand likenesses.',
    'No sensational framing the script does not actually deliver on.',
    'No content that targets or depicts real identifiable private individuals.',
  ],

  video: {
    width: 1080,
    height: 1920,
    fps: 30,
    maxSeconds: 60,
  },

  publishing: {
    perRun: 1,
    requireHumanApproval: true,
    privacyStatus: 'private',
    baseTags: ['shorts', 'science', 'facts', 'nature', 'curiosity'],
    descriptionFooter:
      '\n\nNew shorts most days. Sources for each fact are in the comments.',
  },

  distribution: {
    tiktok: false,
    instagram: false,
  },
};

export default channelConfig;
