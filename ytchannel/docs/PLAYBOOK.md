# Playbook — what this actually earns, and what it takes

Read this before you point the pipeline at a live channel. The code is the easy
part. The decisions below are what determine whether this makes money or burns
a weekend.

---

## 1. The kids-content revenue trap

This is the single most important thing on this page.

If a video's audience is children, US law (COPPA) requires it to be declared
**Made for Kids**. That declaration is not a formality — YouTube responds to it
by turning off, on that video:

- **Personalised ads.** This is the one that matters. Contextual-only ads pay a
  fraction of personalised ones.
- **Comments.** Which also removes one of the engagement signals the algorithm
  reads.
- End screens, cards, viewer notifications, save-to-playlist, channel
  memberships, Super Chat.

So the intuition "kids content gets huge view counts, therefore huge revenue"
breaks at the second step. Kids content genuinely does rack up views. It is also
the **lowest-RPM category on the platform**, and it loses most of the tools you
would otherwise use to convert those views into anything.

You cannot opt out. Declaring a kids-targeted video as general-audience to keep
the ad rates is an FTC matter, not a YouTube-rules matter, and channels have
been penalised for it.

**What this repo does instead.** The default config ships a
`audience: 'general'` channel in a family-safe niche: material that is
completely safe to play near a child, but written for the adult holding the
phone. Same warmth, same subject matter, none of the COPPA cliff. If you want
the genuinely kid-targeted version anyway, set
`audience: 'made_for_kids'` in `config/channel.config.ts` — the pipeline will
declare it correctly on upload and the reviewer will apply child-audience
standards. Just go in knowing what you are choosing.

One more thing, because it kills more channels than anything else: **reusing
existing kids clips — cartoon episodes, nursery-rhyme animations, other people's
footage — is copyright infringement.** Three strikes and the channel is gone,
along with the catalogue. Everything this pipeline produces is either generated
or licensed stock, with the attribution recorded on every job.

---

## 2. The monetisation gate

To earn ad revenue at all, the channel needs YouTube Partner Programme access:

- **1,000 subscribers**, plus
- **4,000 valid public watch hours** in 12 months, **or 10 million valid public
  Shorts views** in 90 days.

Shorts get you to the view threshold far faster than the watch-hours one — that
is the whole reason to start with Shorts.

Then there is the policy that matters most for a project like this. In July
2025 YouTube tightened its monetisation rules around **inauthentic content**:
mass-produced and repetitive material is not eligible for monetisation.
Templated, narration-over-stock-footage output at volume is precisely the shape
that rule was written for.

This is not a reason to abandon automation. It is the reason the pipeline is
built the way it is:

- The **reviewer agent** fact-checks and can kill a script outright.
- Every claim carries a **source**, posted as a comment on upload.
- `requireHumanApproval` is **on by default**, so a person sees every video
  before it goes out.

Automation that drafts, and a human who edits and approves, is a normal
production workflow. Automation that publishes unattended at volume is the thing
that gets demonetised. Keep the gate on.

---

## 3. The actual numbers

Be clear-eyed about Shorts economics. Shorts pay from a revenue-sharing pool,
not from ads attached to your video, and the effective rate is far below
long-form. Publicly reported figures cluster in the region of **$0.01–$0.10 per
1,000 Shorts views**, varying enormously by audience geography — a US/UK/CA
audience is worth several times an equivalent count elsewhere. Long-form in a
strong niche typically runs an order of magnitude higher per view.

Treat any specific number here as a planning estimate, not a promise, and
replace it with your own dashboard data as soon as you have 30 days of it.

What that means in practice:

| Monthly Shorts views | Plausible ad revenue |
| --- | --- |
| 100,000 | a few dollars |
| 1,000,000 | tens of dollars |
| 10,000,000 | hundreds of dollars |

Ten million views a month is a genuinely successful channel, and Shorts ad
revenue alone still will not replace an income. **Anyone telling you otherwise
is selling a course.**

So Shorts are not the business. They are the cheapest audience-acquisition
mechanism on the internet. The business is what you attach to the audience:

1. **Long-form on the same channel.** Shorts build the subscriber base; 8–15
   minute videos monetise it at 10–50× the per-view rate. This is the main
   path, and it is what the `analyse` command is for — find which Shorts topics
   over-perform, then make the long video about that one.
2. **Brand deals**, which start being available in the low tens of thousands of
   subscribers and are priced per video, not per view.
3. **Affiliate or your own product**, via the description footer in the config.
4. **Licensing** individual clips that go wide.

---

## 4. A realistic first 90 days

| Weeks | What you are doing | What success looks like |
| --- | --- | --- |
| 1 | Keys, OAuth, 10 videos rendered to `private`. Watch every one. | The output does not embarrass you. |
| 2–4 | One public video a day. Approve each one by hand. | A handful break 10k views. |
| 5–8 | Drop the worst series, double down on the best. Start long-form. | A clear winning format. |
| 9–12 | Volume on what works. Chase the YPP threshold. | 1,000 subs in sight. |

Most channels in this format do not clear the monetisation threshold. The ones
that do are almost always the ones where a human was making editorial decisions
the whole way through, using automation to remove the tedium rather than the
judgement.

---

## 5. Cost per video

Rough per-video costs at the time of writing, for a ~45 second short:

| Piece | Mock | Real |
| --- | --- | --- |
| Ideas + script + review (Claude) | free | a few cents |
| Voiceover (ElevenLabs / OpenAI) | free (silence) | a few cents |
| Visuals (Pexels stock) | free | free |
| Visuals (generated frames) | — | ~$0.01–0.05 |
| Render (local ffmpeg) | free | free |

Call it well under $0.20 a video all in. At one a day that is pocket change, and
the API quota below will bind long before the cost does.

**The real constraint is the YouTube API quota.** A default project gets 10,000
units a day, and `videos.insert` costs 1,600 of them — roughly **six uploads a
day**, before the analytics calls. Plan around that, or apply for an increase.
