# syntax=docker/dockerfile:1

# ---- Builder -------------------------------------------------------------
FROM node:24-bookworm-slim AS builder

# Build tools are only needed here (native npm modules), not at runtime.
RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 \
        build-essential \
    && rm -rf /var/lib/apt/lists/*

# Use the system Chromium installed in the runtime stage.
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true

WORKDIR /app

# Copy only package files first to leverage Docker cache.
COPY backend/functions/package*.json ./

# Install dependencies (exact versions from the lockfile).
RUN npm ci

# Copy the rest of the backend files and build.
COPY backend/functions ./
RUN npm run build && npm prune --omit=dev

# ---- Runtime -------------------------------------------------------------
FROM node:24-bookworm-slim

# Chromium (system browser for Puppeteer) + its runtime libraries.
# Deliberately NOT installed here: python3, build-essential, libmagic-dev
# (the build stage above uses the first two; libmagic1 below is only the
# shared library civkit loads via libmagic-ffi at import time).
RUN apt-get update && apt-get install -y --no-install-recommends \
        chromium \
        fonts-liberation \
        libnss3 \
        libxss1 \
        libasound2 \
        libatk-bridge2.0-0 \
        libgtk-3-0 \
        libgbm1 \
        libxshmfence1 \
        dumb-init \
        ca-certificates \
        libmagic1 \
    && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    NODE_ENV=production

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/build ./build
COPY --from=builder /app/package.json ./package.json

# Run as the unprivileged `node` user, not root. Chromium still needs
# --no-sandbox inside a container without user namespaces (see
# src/services/puppeteer.ts); the container + non-root user are the
# isolation boundary, and the service must only run on trusted networks
# (see SECURITY.md).
RUN mkdir -p /app/local-storage/instant-screenshots \
    && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

# Use dumb-init to properly handle signals and zombie processes.
ENTRYPOINT ["/usr/bin/dumb-init", "--"]

CMD ["node", "build/server.js"]
