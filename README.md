# 📚 Reader: Local Deployment Edition

[![CI](https://github.com/keponer/markdown_reader/actions/workflows/ci.yml/badge.svg)](https://github.com/keponer/markdown_reader/actions/workflows/ci.yml)
[![CodeQL](https://github.com/keponer/markdown_reader/actions/workflows/codeql.yml/badge.svg)](https://github.com/keponer/markdown_reader/actions/workflows/codeql.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
[![GHCR](https://img.shields.io/badge/GHCR-keponer%2Fmarkdown_reader-2496ED?logo=docker&logoColor=white)](https://github.com/users/keponer/packages/container/package/markdown_reader)

This is a locally deployed adaptation of [Jina AI's Reader](https://github.com/jina-ai/reader) (via [hargup/reader](https://github.com/hargup/reader) and [intergalacticalvariable/reader](https://github.com/intergalacticalvariable/reader)), hardened for self-hosting. See [NOTICE](./NOTICE) for attribution.

## 🎯 What it does

It converts any URL to an LLM-friendly input with `http://127.0.0.1:3000/https://google.com`. Get improved output for your agent and RAG systems at no cost. This tool helps you prepare web content for Large Language Models, making it easier to process and analyze online information.

## 🚀 Key Features

- 🏠 Runs locally using Docker (also runnable directly with Node)
- 🔑 No API keys required - works out of the box!
- 🖼️ Saves screenshots locally instead of uploading to cloud storage
- 📥 Provides download URLs for saved screenshots
- 🌐 Converts web content to LLM-friendly formats
- 🛡️ SSRF guard: loopback/private/reserved addresses (incl. the cloud metadata endpoint) are blocked by default

## ⚠️ Security: read this first

This service **fetches arbitrary URLs server-side by design**, so treat it accordingly:

- It is meant for **local use**. The bundled `docker-compose.yaml` binds port 3000 to `127.0.0.1` only — don't publish it on all interfaces without protection.
- If anyone else can reach it, set **`READER_API_KEY`** and put it behind a reverse proxy (TLS + auth). Without a key it is an unauthenticated open fetcher/scraper.
- Private/reserved target addresses are blocked by default (`ALLOW_PRIVATE_URLS=true` disables this — only on fully trusted networks).
- Screenshot URLs are served without a key (unguessable UUID filenames) so browsers/curl can follow redirects.

Details and known residual risks: [SECURITY.md](./SECURITY.md).

## ⚠️ Limitations

- 📄 Currently does not support parsing PDFs

## 🐳 Docker Deployment

### Option 1: docker compose (recommended)

```bash
git clone https://github.com/keponer/markdown_reader.git
cd markdown_reader
docker compose up -d --build
curl http://127.0.0.1:3000/healthz
```

This binds the service to loopback only and stores screenshots in `./screenshots/` on the host (gitignored).

### Option 2: Using the pre-built image

Tagged releases publish `ghcr.io/keponer/markdown_reader` (multi-arch). Once an image exists:

```bash
docker run -d -p 127.0.0.1:3000:3000 -v /path/to/local-storage:/app/local-storage --name reader-container ghcr.io/keponer/markdown_reader:latest
```

Replace `/path/to/local-storage` with the directory where you want to store screenshots. To stop it: `docker stop reader-container`; to start it again: `docker start reader-container`.

### Option 3: Building the image locally

```bash
git clone https://github.com/keponer/markdown_reader.git
cd markdown_reader
docker build -t reader .
docker run -p 127.0.0.1:3000:3000 -v /path/to/local-storage:/app/local-storage reader
```

## 🖥️ Usage

Once the server is running, use curl to make requests. Examples for each response type:

1. 📝 Markdown (default):
   ```bash
   curl 'http://127.0.0.1:3000/https://google.com'
   ```
2. 📄 Markdown bypassing readability processing:
   ```bash
   curl -H "X-Respond-With: markdown" 'http://127.0.0.1:3000/https://google.com'
   ```
3. 🌐 HTML (returns `documentElement.outerHTML`):
   ```bash
   curl -H "X-Respond-With: html" 'http://127.0.0.1:3000/https://google.com'
   ```
4. 📄 Text (returns `document.body.innerText`):
   ```bash
   curl -H "X-Respond-With: text" 'http://127.0.0.1:3000/https://google.com'
   ```
5. 📸 Screenshot (responds with a redirect to the saved PNG):
   ```bash
   curl -H "X-Respond-With: screenshot" 'http://127.0.0.1:3000/https://google.com'
   ```
6. 📸 Full-page screenshot:
   ```bash
   curl -H "X-Respond-With: pageshot" 'http://127.0.0.1:3000/https://google.com'
   ```

POST is also supported (`POST /` with a JSON body such as `{"url": "https://example.com"}`), as are the upstream headers (`X-Target-Selector`, `X-Remove-Selector`, `X-Wait-For-Selector`, `X-Timeout`, `X-User-Agent`, `X-Set-Cookie`). If `READER_API_KEY` is set, send `X-Api-Key: <key>` (or `Authorization: Bearer <key>`) with every crawl request.

## ⚙️ Configuration

All configuration is via environment variables (see [`backend/functions/.env.example`](./backend/functions/.env.example)):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP listen port |
| `PUBLIC_BASE_URL` | derived from `Host` header | Base URL used in returned screenshot links |
| `READER_API_KEY` | unset (no auth) | If set, crawl requests require this key |
| `ALLOW_PRIVATE_URLS` | `false` | Set `true` to allow loopback/LAN/metadata targets (**disables the SSRF guard**) |
| `READER_RATE_LIMIT_PER_MINUTE` | `60` | Per-IP crawl rate limit (`0` disables) |
| `MAX_CONCURRENT_CRAWLS` | `4` | Max simultaneous crawls (`0` disables) |
| `LOCAL_STORAGE_DIR` | `/app/local-storage` | Screenshot storage dir (Docker default; override for local Node runs) |
| `SCREENSHOT_TTL_DAYS` | `0` (disabled) | Delete screenshots older than N days (checked at startup + daily) |

## 🛠️ Local development (without Docker)

Requires Node ≥ 20. Screenshots need `LOCAL_STORAGE_DIR` pointed somewhere writable.

```bash
cd backend/functions
npm ci
npm test          # builds (tsc) and runs the node:test suite
npm start         # node build/server.js
```

Puppeteer downloads its own Chromium on `npm ci` unless `PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true` is set (the Docker image does this and uses the system Chromium instead; locally you can also point `PUPPETEER_EXECUTABLE_PATH` at any Chrome/Chromium binary).

## 🙏 Acknowledgements

This project is based on the excellent work done by multiple contributors:

1. The original [Jina AI Reader project](https://github.com/jina-ai/reader), which provided the foundation for this tool.
2. [Harsh Gupta's adaptation](https://github.com/hargup/reader), which served as the immediate basis for this Docker deployment version.
3. [intergalacticalvariable/reader](https://github.com/intergalacticalvariable/reader), whose Docker packaging this fork builds on.

## 📜 License

Licensed under the Apache License, Version 2.0 — see [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
