# Setup

The pipeline runs with **no API keys at all** — it will produce a real, correctly
timed MP4 using generated cards and silent audio. Add keys to upgrade each stage
independently.

---

## 0. Prerequisites

- **Node 20+**
- **ffmpeg** on PATH:
  - macOS — `brew install ffmpeg`
  - Ubuntu/Debian — `sudo apt-get install -y ffmpeg`
  - Windows — `winget install Gyan.FFmpeg`

```bash
npm install
cp .env.example .env
npm run doctor     # shows exactly what is and is not configured
npm run once       # produces a video in out/<job-id>/
```

`npm run doctor` is the fastest way to see where you are at any point.

---

## 1. Writing agents — Anthropic

Without this you get built-in fallback ideas and a template script; the pipeline
runs, but nothing is actually *written*. This is the key worth adding first.

1. Get a key at <https://console.anthropic.com>.
2. `ANTHROPIC_API_KEY=sk-ant-...`

`ANTHROPIC_MODEL` defaults to `claude-sonnet-5`, which is the right balance for
this workload. The researcher, scriptwriter, reviewer and analyst all use it.

---

## 2. Voiceover

Pick one:

**ElevenLabs** — the best-sounding option for narration.
1. Key from <https://elevenlabs.io> → Profile.
2. Voice ID from the Voice Library (pick one licensed for commercial use).
3. `TTS_PROVIDER=elevenlabs`, `ELEVENLABS_API_KEY=...`, `ELEVENLABS_VOICE_ID=...`

**OpenAI** — cheaper, perfectly serviceable.
1. `TTS_PROVIDER=openai`, `OPENAI_API_KEY=sk-...`, `OPENAI_TTS_VOICE=onyx`

Leave `TTS_PROVIDER=mock` and every beat becomes silence of the correct length —
useful for testing timing and cuts without spending anything.

---

## 3. Visuals

**Pexels (recommended, free)** — real stock footage, and the Pexels licence
permits commercial use.
1. Key from <https://www.pexels.com/api/>.
2. `VISUALS_PROVIDER=pexels`, `PEXELS_API_KEY=...`

**fal.ai** — generated frames instead of stock, when you want imagery that no
other channel has.
1. `VISUALS_PROVIDER=fal`, `FAL_API_KEY=...`

Either way the source and licence are recorded on the job and written into the
video description, which is the audit trail you want if a claim ever lands.

---

## 4. YouTube upload

Uploading needs OAuth consent, not an API key.

1. <https://console.cloud.google.com> → create a project.
2. **APIs & Services → Library** → enable **YouTube Data API v3**.
3. **OAuth consent screen** → External. While the app is in *Testing*, add the
   channel's Google account under **Test users**, or auth will fail.
4. **Credentials → Create credentials → OAuth client ID → Desktop app.**
5. Put the client ID and secret in `.env`.
6. Run the one-time consent flow:

```bash
npm run auth:youtube
```

It prints a URL, you approve in the browser, and the token lands in
`secrets/youtube-token.json` (gitignored — it is a credential, treat it like a
password). The refresh token is reused from then on, and rotations are persisted
automatically.

### Quota

The default quota is 10,000 units/day and `videos.insert` costs 1,600, so you
get about **six uploads a day**. Request an increase in the Cloud Console if you
need more.

### Two things the API cannot do

- **Pin a comment.** The sources comment is posted automatically; pinning it is
  a manual tap.
- **Set a custom thumbnail on an unverified channel.** Verify the channel by
  phone first, or the thumbnail step will log a warning and carry on.

---

## 5. Crossposting

Both are **off by default** in `config/channel.config.ts`. Turn them on only
after reading this section.

### TikTok

Requires an app on <https://developers.tiktok.com> with Content Posting API
access. Important: unaudited apps can only upload to the user's **drafts**, not
publish directly — direct publishing requires passing TikTok's audit. The
implementation here targets the drafts inbox deliberately, so you tap publish in
the app. Set `TIKTOK_ACCESS_TOKEN` and flip `distribution.tiktok` to `true`.

### Instagram Reels

Requires a **Business or Creator** account linked to a Facebook Page, and a Meta
app with `instagram_content_publish`.

The catch worth knowing before you start: **Instagram fetches the video from a
public URL** — you cannot upload the file directly. You need the render hosted
somewhere reachable (S3, R2, any static host) and `PUBLIC_RENDER_BASE_URL` set
to that base. Then set `INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_USER_ID`, and flip
`distribution.instagram`.

---

## 6. Scheduling

`.github/workflows/daily.yml` runs the pipeline on a schedule with the secrets
stored in the repo. Read the comments in it first — it defaults to producing and
stopping at the approval gate, **not** publishing unattended, and
docs/PLAYBOOK.md §2 explains why that default is the right one.

A cron job or a small VM works just as well:

```bash
0 9 * * *  cd /path/to/ytchannel && npm run once >> pipeline.log 2>&1
```
