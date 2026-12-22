# Stage 1: Build the TypeScript application
FROM node:20-slim AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# Stage 2: Production runtime
FROM node:20-slim

# Install system dependencies: python3 (required by yt-dlp), ffmpeg (for audio conversion), and curl/ca-certificates
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    curl \
    ffmpeg \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install only production dependencies
COPY package*.json ./
RUN npm ci --omit=dev

# Copy compiled JavaScript (do not bake user data from ./data into the image)
COPY --from=builder /app/dist ./dist

# Pre-install Linux yt-dlp binary onto PATH so youtubeService detects it without re-downloading
RUN curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp && \
    chmod a+rx /usr/local/bin/yt-dlp

# Persistent data directory aligned with server/src/utils/paths.ts and fly.toml mount
RUN mkdir -p /app/data/uploads/tracks /app/data/uploads/covers /app/data/sync /app/data/lyrics /app/data/tracks_cache

EXPOSE 3001
ENV PORT=3001
ENV NODE_ENV=production
ENV SINGULARITY_DATA_DIR=/app/data
ENV NODE_OPTIONS=--max-old-space-size=768

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3001/api/health || exit 1

CMD ["node", "dist/index.js"]
