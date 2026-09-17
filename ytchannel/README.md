# ytchannel

An agent-run production line for a faceless short-form video channel. It
commissions an idea, writes and fact-checks a script, records a voiceover,
sources visuals, renders a vertical video, uploads it to YouTube and crossposts
it — with a human approving each one before it goes out.

**Start here:** [docs/PLAYBOOK.md](docs/PLAYBOOK.md) explains what this
realistically earns and why the default channel is *not* aimed at kids. It will
save you more time than the code will.

---

## Quick start

Needs Node 20+ and ffmpeg. Runs with **no API keys** — you get a real MP4 with
generated cards and silent narration, which is enough to check the whole
pipeline works before spending anything.

```bash
npm install
cp .env.example .env
npm run doctor      # what is configured, what is mocked
npm run once        # produce one video into out/<job-id>/
npm run queue       # see where every job stands
```

Add keys in the order in [docs/SETUP.md](docs/SETUP.md): Anthropic first (it is
what makes the writing real), then TTS, then Pexels, then YouTube OAuth.

---

## The pipeline

```
 researcher ─▶ scriptwriter ─▶ reviewer ─▶ voice ─▶ visuals ─▶ editor ─▶ [human] ─▶ publisher ─▶ distributor
      ▲                            │                                                    │
      │                            ▼ up to 3 drafts, then abandoned                     ▼
      └──────────────── analyst ◀──────────────────────────────────────────────── YouTube stats
```

| Agent | Does | Lives in |
| --- | --- | --- |
| **researcher** | Picks the next topic, given everything already published so the catalogue does not repeat itself. | `src/agents/researcher.ts` |
| **scriptwriter** | Hook, beats, captions, visual directions, metadata, sources. | `src/agents/scriptwriter.ts` |
| **reviewer** | Deterministic checks, then a model fact-check and quality score. Can kill the job. | `src/agents/reviewer.ts` |
| **voice** | Per-beat TTS, which is what gives the editor exact timings. | `src/agents/voice.ts` |
| **visuals** | One stock clip or generated frame per beat, with licence recorded. | `src/agents/visuals.ts` |
| **editor** | ffmpeg: fill to 1080×1920, slow push on stills, burned-in captions, mux. | `src/agents/editor.ts` |
| **publisher** | YouTube upload, thumbnail, sources comment, Made-for-Kids declaration. | `src/agents/publisher.ts` |
| **distributor** | TikTok drafts and Instagram Reels. Off by default. | `src/agents/distributor.ts` |
| **analyst** | Pulls performance, groups by series, writes the next brief. | `src/agents/analyst.ts` |

Each job is a JSON file in `.state/` with its stage and a full audit trail. The
orchestrator saves after every stage, so a crash or an outage resumes rather
than repeating paid work. A failed job is parked, not fatal to the batch.

---

## Commands

```bash
npm run once              # one video
npm run batch             # three
npm run queue             # all jobs and their stage
npm run approve -- <id>   # approve a rendered job and publish it
npm run publish           # publish everything at the approval gate
npm run analyse           # pull stats, write out/analytics-brief.md
npm run auth:youtube      # one-time OAuth consent
npm run doctor            # configuration check

npm run dev -- show <id>     # dump a job as JSON
npm run dev -- resume <id>   # retry a stalled or failed job
npm run dev -- reject <id> [reason]
```

---

## Configuring the channel

Everything editorial lives in [`config/channel.config.ts`](config/channel.config.ts) —
niche, voice, series formats, content rules, video spec, publishing behaviour.
Changing what the channel is about is a config edit, not a code change.

Three settings to understand before going live:

- **`audience`** — `'general'` or `'made_for_kids'`. This is a legal declaration
  with large revenue consequences. [PLAYBOOK.md §1](docs/PLAYBOOK.md).
- **`publishing.requireHumanApproval`** — on by default. It is both the quality
  floor and the thing keeping the channel on the right side of YouTube's
  inauthentic-content rules. [POLICY.md](docs/POLICY.md).
- **`publishing.privacyStatus`** — starts at `private`. Leave it there until you
  have watched enough output to trust it.

---

## What this does not do

Being straight about the edges:

- **It is not a money printer.** Shorts ad revenue is small; the channel is an
  audience-acquisition machine and the money comes from what you attach to the
  audience. The arithmetic is in [PLAYBOOK.md §3](docs/PLAYBOOK.md).
- **It should not run fully unattended.** The approval gate exists for a policy
  reason, not a paranoia reason.
- **It does not pin comments or verify your channel** — both are manual taps the
  API does not expose.
- **It does not repurpose other people's clips.** That is the fastest route to a
  deleted channel.

---

## Docs

- [PLAYBOOK.md](docs/PLAYBOOK.md) — economics, the kids-content trap, a
  realistic first 90 days, cost per video.
- [SETUP.md](docs/SETUP.md) — every key, in the order worth adding them.
- [POLICY.md](docs/POLICY.md) — the rules that can end a channel, and where each
  one is enforced in the code.
