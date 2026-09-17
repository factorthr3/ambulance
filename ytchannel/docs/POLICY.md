# Policy — the rules the pipeline is built around

The constraints below are the ones that can end a channel rather than merely
slow it down. Each maps to something concrete in the code.

---

## Made for Kids (COPPA)

**Rule.** If a video's audience is children, it must be declared Made for Kids.
This is a US legal obligation enforced by the FTC, not a YouTube preference.
Declaring kids-targeted content as general-audience to keep better ad rates is
the thing the FTC actually fines people for.

**Consequence.** A Made for Kids video loses personalised ads, comments, end
screens, cards, notifications, playlists and memberships. See
[PLAYBOOK.md §1](PLAYBOOK.md) for what that does to the economics.

**In the code.** `config.audience` sets `selfDeclaredMadeForKids` on every
upload (`src/integrations/youtube.ts`). It is never inferred per video —
mis-declaring is worse than any upside from getting it right occasionally.

---

## Inauthentic content

**Rule.** YouTube's monetisation policies were tightened in July 2025 around
mass-produced and repetitive content. Material that is templated and churned out
at volume is not eligible for monetisation.

**In the code.** Three deliberate design choices:

- `publishing.requireHumanApproval` defaults to `true` — a person approves every
  upload.
- The researcher is given the channel's existing titles and instructed not to
  repeat or paraphrase them, so the catalogue does not converge on one idea in
  six costumes.
- The reviewer scores quality and kills anything under `MIN_QUALITY_SCORE`, with
  a hard cap of three drafts before the job is abandoned.

**The judgement call.** Automation that drafts and a human who approves is
ordinary production. Automation that publishes unattended at volume is what the
policy targets. Turning off the approval gate moves you from the first category
to the second.

---

## Copyright

**Rule.** Uploading footage, music or characters you do not have rights to earns
copyright strikes. Three live strikes and the channel is deleted with its
catalogue.

**In the code.**

- Nothing is ever scraped or reused from another channel. Visuals are either
  generated or licensed stock.
- Every asset records an `attribution` string, aggregated into the video
  description on upload.
- A content rule bans copyrighted characters, music and brand likenesses, and
  the reviewer enforces it.

**Still on you:** if you swap in a stock provider, check its licence covers
commercial use and monetised platforms. Not all "free" stock does.

---

## Misinformation

**Rule.** Confidently wrong content is a credibility problem first and a policy
problem second. A model asserting a plausible-sounding invented fact is the
normal failure mode of a pipeline like this.

**In the code.**

- The scriptwriter must produce a `sources` list; a script without one fails the
  deterministic check before any model is consulted.
- The reviewer fact-checks each claim independently and marks it `sound`,
  `doubtful` or `wrong`. Anything not `sound` becomes a blocking violation.
- The sources are posted as a comment on upload, so the claims are checkable in
  public.
- A content rule bans medical, legal and financial advice outright — the
  categories where being wrong does real harm.

---

## Platform terms

- **YouTube API quota** — 10,000 units/day by default, 1,600 per upload. About
  six uploads a day.
- **TikTok** — unaudited apps may only post to drafts. The distributor targets
  the drafts inbox deliberately; publishing directly without passing the audit
  is a terms violation.
- **Instagram** — Reels publishing needs a Business/Creator account and pulls
  the video from a public URL rather than accepting a direct upload.
- **Sub-minute Shorts** — Shorts may run up to 3 minutes, but `video.maxSeconds`
  defaults to 60 because retention falls off a cliff well before that.

---

## Where automation stops

The gates that exist on purpose, and what turning them off costs:

| Gate | Default | If you disable it |
| --- | --- | --- |
| `requireHumanApproval` | on | Unreviewed video goes public. This is the main monetisation risk. |
| `privacyStatus` | `private` | First uploads land publicly before you have seen the quality. |
| Reviewer quality threshold | 70 | Weak scripts render and publish. |
| Draft limit (3) | on | A stuck job loops on API spend indefinitely. |

Ship with all four on. Loosen them one at a time, only once you have watched
enough output to know what the pipeline actually produces on a bad day.
