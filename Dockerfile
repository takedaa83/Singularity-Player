# Multi-stage build for Singularity Music Player
FROM node:20-bookworm-slim AS builder

WORKDIR /app

# Install build tools
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy package descriptors
COPY package*.json ./
COPY client/package*.json ./client/
COPY server/package*.json ./server/

# Install all dependencies (skip Electron binary download inside server/web Docker image)
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN npm ci

# Copy source files
COPY client/ ./client/
COPY server/ ./server/

# Build client and server
RUN npm run build

# Production runtime stage
FROM node:20-bookworm-slim AS runner

WORKDIR /app

# Install runtime dependencies: ffmpeg, python3, curl, ca-certificates
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install latest yt-dlp binary
RUN curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp

# Copy package manifests and production dependencies
COPY package*.json ./
COPY client/package*.json ./client/
COPY server/package*.json ./server/

RUN npm ci --omit=dev

# Copy built server and client artifacts
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/client/dist ./client/dist

# Persistent data directory aligned with server/src/utils/paths.ts
RUN mkdir -p /app/data/uploads/tracks /app/data/uploads/covers /app/data/sync /app/data/lyrics /app/data/tracks_cache

ENV NODE_ENV=production
ENV PORT=8000
ENV SINGULARITY_DATA_DIR=/app/data
ENV NODE_OPTIONS=--max-old-space-size=384

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8000/api/health || exit 1

CMD ["node", "server/dist/index.js"]
