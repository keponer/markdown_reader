# Security policy

## Threat model (read this first)

Reader fetches arbitrary URLs server-side and renders them in headless
Chromium. That makes it powerful for local/agent use — and dangerous to
expose carelessly:

- **Do not expose it directly to the internet.** Run it on loopback
  (the default `docker-compose.yaml` binding) or a trusted private
  network.
- If others must reach it, set `READER_API_KEY`, terminate TLS and add
  authentication/rate limiting at a reverse proxy. The in-app rate
  limit (`READER_RATE_LIMIT_PER_MINUTE`) and concurrency cap
  (`MAX_CONCURRENT_CRAWLS`) are a seatbelt, not production-grade abuse
  protection.
- Chromium runs with `--no-sandbox` (required inside a container
  without user namespaces) but as a non-root user. The container is
  the isolation boundary — keep it that way, and don't mount the
  Docker socket or host paths beyond the screenshots volume.
- Screenshot URLs are unauthenticated by design (unguessable UUID
  filenames) so redirects work for browsers and curl.

## What is protected

- **SSRF guard**: crawl targets that are loopback, private, CGNAT,
  link-local (including `169.254.169.254` cloud metadata), reserved,
  multicast, or documentation addresses are rejected, as are hostnames
  resolving to such addresses and metadata hostnames. Subresource and
  redirect requests inside Chromium pass the same literal check.
  - Residual risk: DNS rebinding (TOCTOU between our DNS check and
    Chromium's own resolution) is not fully excluded. Another reason
    to keep the service off untrusted networks.
  - `ALLOW_PRIVATE_URLS=true` disables the guard. Only use it when
    you deliberately need to fetch intranet pages.
- **Path traversal**: only generated `screenshot-<uuid>.png` /
  `pageshot-<uuid>.png` filenames can be read back from storage.
- **Credential hygiene**: request headers, cookies, and proxy
  credentials are not logged (proxy URLs are redacted before logging).

## Known residual issues

- `npm audit` currently reports a small number of advisories in
  transitive dependencies of upstream frameworks/tooling
  (`extract-zip` via `@puppeteer/browsers` — build/download-time only
  and unused with system Chromium; `glob` via legacy plugin chains;
  `zod` via `chromium-bidi`, unused on the classic CDP path we use).
  None are reachable from the HTTP surface as deployed; Dependabot
  will propose upgrades as upstream patches land.
- Stateful protections (rate limit, domain circuit-breaker) are
  in-memory per process: they reset on restart and don't coordinate
  across replicas. This image runs a single process by design.

## Reporting a vulnerability

Please report privately via **GitHub Private Vulnerability Reporting**
(the repository's *Security* tab → “Report a vulnerability”) rather
than a public issue. Include reproduction steps and impact. As a
small self-hosted project there is no SLA, but reports are read and
fixed releases published when warranted.
