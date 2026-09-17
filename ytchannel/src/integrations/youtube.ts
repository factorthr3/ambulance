import { createReadStream } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createServer } from 'node:http';
import { google, type youtube_v3 } from 'googleapis';
import type { OAuth2Client } from 'google-auth-library';
import { env, requireEnv } from '../lib/env.ts';
import { log } from '../lib/logger.ts';

/**
 * YouTube Data API client.
 *
 * Uploading requires a user-consented OAuth token, not an API key. Run
 * `npm run auth:youtube` once; the refresh token is written to
 * YOUTUBE_TOKEN_PATH and reused from then on.
 */

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
];

function tokenPath(): string {
  return env('YOUTUBE_TOKEN_PATH') ?? './secrets/youtube-token.json';
}

export function youtubeConfigured(): boolean {
  return env('YOUTUBE_CLIENT_ID') !== undefined && env('YOUTUBE_CLIENT_SECRET') !== undefined;
}

function oauthClient(): OAuth2Client {
  return new google.auth.OAuth2(
    requireEnv('YOUTUBE_CLIENT_ID', 'upload to YouTube'),
    requireEnv('YOUTUBE_CLIENT_SECRET', 'upload to YouTube'),
    env('YOUTUBE_REDIRECT_URI') ?? 'http://localhost:8787/oauth2callback',
  );
}

/** Interactive one-time consent flow. Serves the callback on localhost. */
export async function authorise(): Promise<void> {
  const client = oauthClient();
  const url = client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent', // forces a refresh_token even on re-auth
    scope: SCOPES,
  });

  const redirect = new URL(env('YOUTUBE_REDIRECT_URI') ?? 'http://localhost:8787/oauth2callback');
  const port = Number(redirect.port || 8787);

  console.log('\nOpen this URL in the browser signed in to the channel:\n');
  console.log(`  ${url}\n`);
  console.log(`Waiting for the redirect on ${redirect.origin}...\n`);

  const code = await new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const incoming = new URL(req.url ?? '/', redirect.origin);
      if (incoming.pathname !== redirect.pathname) {
        res.writeHead(404).end();
        return;
      }
      const c = incoming.searchParams.get('code');
      const error = incoming.searchParams.get('error');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        c
          ? '<h1>Authorised</h1><p>You can close this tab and return to the terminal.</p>'
          : `<h1>Authorisation failed</h1><p>${error ?? 'no code returned'}</p>`,
      );
      server.close();
      if (c) resolve(c);
      else reject(new Error(error ?? 'No authorisation code returned.'));
    });
    server.listen(port);
    server.on('error', reject);
  });

  const { tokens } = await client.getToken(code);
  const path = tokenPath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(tokens, null, 2), 'utf8');
  log.ok(`YouTube token saved to ${path}. Keep it out of version control.`);
}

async function authedClient(): Promise<OAuth2Client> {
  const client = oauthClient();
  let raw: string;
  try {
    raw = await readFile(tokenPath(), 'utf8');
  } catch {
    throw new Error(`No YouTube token at ${tokenPath()}. Run: npm run auth:youtube`);
  }
  client.setCredentials(JSON.parse(raw));

  // Persist rotated refresh tokens so long-running automation never falls out
  // of auth silently.
  client.on('tokens', (tokens) => {
    if (tokens.refresh_token) {
      void readFile(tokenPath(), 'utf8')
        .then((existing) =>
          writeFile(tokenPath(), JSON.stringify({ ...JSON.parse(existing), ...tokens }, null, 2), 'utf8'),
        )
        .catch(() => log.warn('Could not persist refreshed YouTube token.'));
    }
  });

  return client;
}

export interface UploadInput {
  videoPath: string;
  thumbnailPath?: string;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: 'public' | 'unlisted' | 'private';
  madeForKids: boolean;
  /** Posted as a comment after upload. The API cannot pin it — do that by hand. */
  firstComment?: string;
}

export async function uploadVideo(input: UploadInput): Promise<{ videoId: string; url: string }> {
  const auth = await authedClient();
  const yt = google.youtube({ version: 'v3', auth });

  log.step('publisher', `uploading "${input.title}" (${input.privacyStatus})`);

  const res = await yt.videos.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: {
        title: input.title.slice(0, 100),
        description: input.description.slice(0, 5000),
        tags: input.tags.slice(0, 15),
        // 27 = Education. Change if the niche changes.
        categoryId: '27',
      },
      status: {
        privacyStatus: input.privacyStatus,
        // Legally required declaration under COPPA. Never guess this.
        selfDeclaredMadeForKids: input.madeForKids,
      },
    },
    media: { body: createReadStream(input.videoPath) },
  });

  const videoId = res.data.id;
  if (!videoId) throw new Error('YouTube upload returned no video id.');

  if (input.thumbnailPath) {
    try {
      await yt.thumbnails.set({ videoId, media: { body: createReadStream(input.thumbnailPath) } });
    } catch (err) {
      // Custom thumbnails need a verified channel; not worth failing an upload.
      log.warn(`Thumbnail upload skipped: ${String(err)}`);
    }
  }

  if (input.firstComment) {
    try {
      await postComment(yt, videoId, input.firstComment);
    } catch (err) {
      log.warn(`Sources comment failed: ${String(err)}`);
    }
  }

  return { videoId, url: `https://www.youtube.com/shorts/${videoId}` };
}

async function postComment(yt: youtube_v3.Youtube, videoId: string, text: string): Promise<void> {
  await yt.commentThreads.insert({
    part: ['snippet'],
    requestBody: {
      snippet: { videoId, topLevelComment: { snippet: { textOriginal: text.slice(0, 9000) } } },
    },
  });
}

export interface VideoStats {
  videoId: string;
  title: string;
  publishedAt: string;
  views: number;
  likes: number;
  comments: number;
}

/** Public statistics for the channel's recent uploads. */
export async function recentStats(maxResults = 20): Promise<VideoStats[]> {
  const auth = await authedClient();
  const yt = google.youtube({ version: 'v3', auth });

  const channels = await yt.channels.list({ part: ['contentDetails'], mine: true });
  const uploadsId = channels.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploadsId) throw new Error('Could not find the uploads playlist for this channel.');

  const playlist = await yt.playlistItems.list({
    part: ['contentDetails'],
    playlistId: uploadsId,
    maxResults,
  });

  const ids = (playlist.data.items ?? [])
    .map((i) => i.contentDetails?.videoId)
    .filter((v): v is string => Boolean(v));
  if (ids.length === 0) return [];

  const videos = await yt.videos.list({ part: ['snippet', 'statistics'], id: ids });

  return (videos.data.items ?? []).map((v) => ({
    videoId: v.id ?? '',
    title: v.snippet?.title ?? '',
    publishedAt: v.snippet?.publishedAt ?? '',
    views: Number(v.statistics?.viewCount ?? 0),
    likes: Number(v.statistics?.likeCount ?? 0),
    comments: Number(v.statistics?.commentCount ?? 0),
  }));
}
