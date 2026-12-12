# Contributing

Thanks for your interest! This is a small self-hosted fork; keep changes
focused and security-conscious (see [SECURITY.md](./SECURITY.md)).

## Development setup

Requires Node ≥ 20 (Node 24 LTS is what CI and Docker use).

```bash
cd backend/functions
npm ci
npm test     # tsc build + node:test suite (security guards included)
npm start    # node build/server.js on $PORT (default 3000)
```

For screenshot mode outside Docker, set `LOCAL_STORAGE_DIR` to a
writable directory. For the full container experience:

```bash
docker compose up --build
```

## Guidelines

- Run `npm test` before submitting; add tests for security-relevant
  behaviour (the SSRF/path-traversal guards in `src/utils/security.ts`
  are the model).
- Never commit secrets, `.env` files, or screenshots; they are
  gitignored — keep it that way.
- Keep the dependency surface minimal: if you add a dependency, be
  able to say which import needs it. (Unused Firebase/cloud SDKs were
  deliberately removed.)
- By submitting a contribution you agree it is licensed under
  Apache-2.0 (see [LICENSE](./LICENSE)), consistent with the
  upstream project.
