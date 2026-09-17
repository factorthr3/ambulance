/** The data contract every agent in the pipeline reads and writes. */

export type Stage =
  | 'idea'
  | 'scripted'
  | 'reviewed'
  | 'voiced'
  | 'visuals'
  | 'rendered'
  | 'awaiting_approval'
  | 'published'
  | 'distributed'
  | 'rejected'
  | 'failed';

export interface Idea {
  seriesId: string;
  workingTitle: string;
  /** The specific thing the short explains. One sentence. */
  angle: string;
  /** Why this earns a watch now — the reason a viewer stops scrolling. */
  hookRationale: string;
  /** Where the facts come from, so the reviewer can sanity-check them. */
  factBasis: string;
}

export interface ScriptBeat {
  /** Voiceover for this beat. One or two sentences, speakable in a breath. */
  vo: string;
  /** What is on screen. Drives the stock search or image prompt. */
  visual: string;
  /** Burned-in caption. Short — three to five words. */
  caption: string;
}

export interface Script {
  title: string;
  /** First 1.5 seconds. Makes or breaks retention. */
  hook: ScriptBeat;
  beats: ScriptBeat[];
  /** Closing line. A question or a callback, never "like and subscribe". */
  outro: ScriptBeat;
  description: string;
  tags: string[];
  /** Claim -> where it comes from. Posted as the sources comment on upload. */
  sources: { claim: string; source: string }[];
}

export interface ReviewResult {
  approved: boolean;
  /** Blocking problems. Non-empty means the job is rejected. */
  violations: string[];
  /** Non-blocking improvements, applied on the next revision pass. */
  notes: string[];
  /** 0-100. Below `minQualityScore` is treated as a rejection. */
  qualityScore: number;
}

export interface VoiceTrack {
  audioPath: string;
  durationSeconds: number;
  /** Per-beat timing, used to sync captions and visual cuts. */
  segments: { index: number; startSeconds: number; endSeconds: number }[];
}

export interface VisualAsset {
  beatIndex: number;
  /** Local path to an image or video clip. */
  path: string;
  kind: 'image' | 'video';
  /** Where it came from, for the licence audit trail. */
  attribution: string;
}

export interface PublishResult {
  videoId: string;
  url: string;
  publishedAt: string;
}

export interface DistributionResult {
  platform: string;
  ok: boolean;
  url?: string;
  error?: string;
}

export interface Job {
  id: string;
  createdAt: string;
  updatedAt: string;
  stage: Stage;
  idea: Idea;
  script?: Script;
  review?: ReviewResult;
  voice?: VoiceTrack;
  visuals?: VisualAsset[];
  renderPath?: string;
  thumbnailPath?: string;
  publish?: PublishResult;
  distribution?: DistributionResult[];
  /** Append-only audit trail. Every agent writes one line per action. */
  history: { at: string; agent: string; message: string }[];
  error?: string;
}
