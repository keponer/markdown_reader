import 'reflect-metadata';
import express from 'express';
import { container } from 'tsyringe';
import { CrawlerHost } from './cloud-functions/crawler';
import path from 'path';
import { timingSafeEqual } from 'crypto';
import { getLocalStorageDir, pruneOldScreenshots } from './utils/security';

const app = express();
const port = process.env.PORT || 3000;

const crawlerHost = container.resolve(CrawlerHost);

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// Baseline security headers (the crawl handler sets its own Content-Type).
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// Liveness probe (Docker HEALTHCHECK). Deliberately unauthenticated and
// independent of the browser service state.
app.get('/healthz', (_req, res) => {
  res.status(200).type('text/plain').send('ok');
});

// Root info endpoint (no crawl target): usage summary as text or JSON.
// Deliberately unauthenticated like /healthz — it reveals no data
// beyond how to call the service.
app.get('/', (req, res) => {
  const info = crawlerHost.getIndex() as any;
  // Default to the human-readable text form; JSON only when the
  // client explicitly asks for it (Accept: */* would match json
  // first under req.accepts negotiation).
  if ((req.get('accept') || '').includes('application/json')) {
    res.status(200).json({ ...info });
  } else {
    res.status(200).type('text/plain').send(info.toString());
  }
});

// Serve static files from the local-storage directory. Filenames are
// unguessable UUIDs; the crawl handler re-validates names if a request
// falls through to it (see resolveScreenshotPath).
app.use('/instant-screenshots', express.static(path.join(getLocalStorageDir(), 'instant-screenshots')));

// --- Optional API-key auth -------------------------------------------------
// Unset by default (local/loopback use). Set READER_API_KEY before
// exposing this service to anyone you do not fully trust: it fetches
// arbitrary URLs by design. Send it as `X-Api-Key: <key>` or
// `Authorization: Bearer <key>`.
function apiKeyValid(req: express.Request): boolean {
  const expected = process.env.READER_API_KEY;
  if (!expected) return true;
  const header = req.get('x-api-key');
  const auth = req.get('authorization');
  const provided = header || (auth && auth.toLowerCase().startsWith('bearer ') ? auth.slice(7) : undefined);
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// --- Rate limiting ---------------------------------------------------------
// Per-IP sliding window over crawl requests. In-memory only, which is
// correct for the single-process deployment this image runs.
// READER_RATE_LIMIT_PER_MINUTE=0 disables. Default: 60/min/IP.
const rateLimitPerMinute = Number(process.env.READER_RATE_LIMIT_PER_MINUTE ?? '60');
const hitsByIp = new Map<string, number[]>();

function rateLimited(req: express.Request): boolean {
  if (!rateLimitPerMinute || rateLimitPerMinute <= 0) return false;
  const now = Date.now();
  const windowStart = now - 60_000;
  const ip = req.ip || 'unknown';
  const hits = (hitsByIp.get(ip) || []).filter((t) => t > windowStart);
  hits.push(now);
  hitsByIp.set(ip, hits);
  // Opportunistic cleanup so the map does not grow without bound.
  if (hitsByIp.size > 10_000) {
    for (const [key, value] of hitsByIp) {
      if (!value.some((t) => t > windowStart)) hitsByIp.delete(key);
    }
  }
  return hits.length > rateLimitPerMinute;
}

// --- Concurrency cap -------------------------------------------------------
// Each crawl drives a Chromium page; unbounded concurrency is a trivial
// memory/CPU DoS. MAX_CONCURRENT_CRAWLS=0 disables. Default: 4.
const maxConcurrent = Number(process.env.MAX_CONCURRENT_CRAWLS ?? '4');
let activeCrawls = 0;

// Express 5: app.all('*') is no longer valid path syntax; a trailing
// app.use() handler matches every remaining method+path.
app.use(async (req, res) => {
  if (!apiKeyValid(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (rateLimited(req)) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'Too many requests' });
  }
  if (maxConcurrent > 0 && activeCrawls >= maxConcurrent) {
    res.setHeader('Retry-After', '5');
    return res.status(503).json({ error: 'Server busy, try again shortly' });
  }

  activeCrawls++;
  try {
    await crawlerHost.crawl(req, res);
  } catch (error: any) {
    console.error('Error during crawl:', error);
    if (error?.message?.includes('Invalid TLD')) {
      res.status(400).json({ error: 'Invalid URL or TLD' });
    } else {
      res.status(500).json({ error: 'An error occurred during the crawl' });
    }
  } finally {
    activeCrawls--;
  }
});

// Optional screenshot retention: SCREENSHOT_TTL_DAYS=N prunes generated
// screenshots older than N days at startup and then daily. Default 0
// (disabled) — screenshots otherwise accumulate in the storage volume.
const screenshotTtlDays = Number(process.env.SCREENSHOT_TTL_DAYS ?? '0');
function pruneScreenshots(): void {
  if (!screenshotTtlDays || screenshotTtlDays <= 0) return;
  const removed = pruneOldScreenshots(path.join(getLocalStorageDir(), 'instant-screenshots'), screenshotTtlDays);
  if (removed > 0) {
    console.log(`Pruned ${removed} expired screenshot(s)`);
  }
}
pruneScreenshots();
if (screenshotTtlDays > 0) {
  setInterval(pruneScreenshots, 24 * 60 * 60 * 1000).unref?.();
}

app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});

export default app;
