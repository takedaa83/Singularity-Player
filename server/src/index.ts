import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import * as path from 'path';
import * as fs from 'fs';
import http from 'http';
import https from 'https';

// Routes
import searchRouter from './routes/search';
import uploadRouter from './routes/upload';
import streamRouter from './routes/stream';
import downloadRouter from './routes/download';
import ytRouter from './routes/yt';
import lyricsRouter from './routes/lyrics';
import downloadsRouter from './routes/downloads';
import syncRouter from './routes/sync';
import spotifyRouter from './routes/spotify';
import localScannerRouter from './routes/localScanner';
import updaterRouter from './routes/updater';
import { preWarmClient, ensureYtDlpBinary } from './services/youtubeService';
import { checkCookieHealth } from './services/customInnertube';
import { ytdlpPool } from './services/processPool';

import { getUploadsDir } from './utils/paths';

const app = express();
const PORT = process.env.PORT || 8000;

// Trust reverse proxy (Render) for correct rate limiting IP validation
app.set('trust proxy', 1);

// Ensure uploads folders exist safely
const uploadsTracksDir = getUploadsDir('tracks');
const uploadsCoversDir = getUploadsDir('covers');

// Middlewares
app.use(helmet({
  crossOriginResourcePolicy: false,
}));

app.use(compression({
  filter: (req, res) => {
    // Skip compression for binary audio streaming, downloads, and SSE routes
    if (
      req.path.startsWith('/api/stream') ||
      req.path.startsWith('/api/download') ||
      req.path.startsWith('/api/yt/stream') ||
      req.path.startsWith('/api/yt/proxy') ||
      req.path.startsWith('/api/yt/download') ||
      req.path.startsWith('/api/downloads/file') ||
      req.path.startsWith('/api/downloads/progress')
    ) {
      return false;
    }
    const contentType = String(res.getHeader('Content-Type') || '').toLowerCase();
    if (
      contentType.startsWith('audio/') ||
      contentType.startsWith('video/') ||
      contentType.includes('text/event-stream') ||
      contentType.includes('application/octet-stream')
    ) {
      return false;
    }
    return compression.filter(req, res);
  }
}));

const defaultAllowedOrigins = [
  'http://localhost:5173',
  'http://localhost:8000',
  'http://localhost:3001',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:8000',
  'http://127.0.0.1:3001',
];

const envAllowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
const allowAllOrigins = envAllowedOrigins.includes('*');
const allowedOrigins = envAllowedOrigins.length > 0 ? envAllowedOrigins : defaultAllowedOrigins;

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (Electron native, file://, local server requests)
    if (!origin || origin === 'null' || allowAllOrigins || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Cross-Origin Request Blocked by Singularity Security Policy'));
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Range', 'Authorization', 'X-Goog-Visitor-Id', 'X-Requested-With'],
  exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length'],
  credentials: true
}));

app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https:; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self' data: blob: https:;");
  next();
});

app.use('/api/sync/push', express.json({ limit: '25mb' }));
app.use(express.json({ limit: '1mb' }));

// Rate Limiting — Configurable via environment variables
const generalLimiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 1 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_MAX) || 300,
  message: { error: 'Too many requests, please try again later.' }
});

const uploadLimiter = rateLimit({
  windowMs: Number(process.env.UPLOAD_RATE_LIMIT_WINDOW_MS) || 5 * 60 * 1000,
  max: Number(process.env.UPLOAD_RATE_LIMIT_MAX) || 50,
  message: { error: 'Upload rate limit exceeded. Please wait a few minutes.' }
});

// Static directory serving for cover art (with cache headers)
app.use('/api/covers', (req, res, next) => {
  res.setHeader('Cache-Control', 'public, max-age=86400'); // 24h cache
  next();
}, express.static(uploadsCoversDir));

// Route bindings
app.use('/api/search', generalLimiter, searchRouter);
app.use('/api/upload', uploadLimiter, uploadRouter);
app.use('/api/stream', streamRouter); // streaming route (no rate limiting to support seeking and Range requests)
app.use('/api/download', downloadRouter); // downloading route (no rate limiting to support large file downloads)

// Exempt streaming/downloading endpoints under /api/yt from rate limiting (match req.path only)
const ytLimiter = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (
    req.path.startsWith('/stream') ||
    req.path.startsWith('/download') ||
    req.path.startsWith('/proxy')
  ) {
    return next();
  }
  generalLimiter(req, res, next);
};
app.use('/api/yt', ytLimiter, ytRouter);

app.use('/api/lyrics', generalLimiter, lyricsRouter);

// Exempt streaming/SSE endpoints under /api/downloads from rate limiting (match req.path only)
const downloadsLimiter = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (
    req.path.startsWith('/file') ||
    req.path.startsWith('/progress')
  ) {
    return next();
  }
  generalLimiter(req, res, next);
};
app.use('/api/downloads', downloadsLimiter, downloadsRouter);
app.use('/api/sync', generalLimiter, syncRouter);
app.use('/api/spotify', generalLimiter, spotifyRouter);
app.use('/api/library', generalLimiter, localScannerRouter);
app.use('/api/updater', generalLimiter, updaterRouter);

// Image Proxy Endpoint to bypass CORS blocks for canvas-based color extraction
app.get('/api/proxy-image', (req, res) => {
  const imageUrl = req.query.url;
  if (typeof imageUrl !== 'string' || !imageUrl.trim()) {
    res.status(400).json({ error: 'url parameter is required and must be a string' });
    return;
  }
  
  // If local cover art path, redirect strictly within /api/covers/ (reject // protocol-relative URLs)
  if (imageUrl.startsWith('/api/covers/') && !imageUrl.startsWith('//')) {
    res.redirect(imageUrl);
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(imageUrl);
  } catch (err) {
    res.status(400).json({ error: 'Invalid URL format' });
    return;
  }

  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    res.status(400).json({ error: 'Only HTTP/HTTPS image URLs are allowed' });
    return;
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  
  // Whitelist YouTube, Google, iTunes, and Deezer CDN image domains to prevent SSRF
  const allowedHosts = [
    'i.ytimg.com',
    'ytimg.com',
    'googleusercontent.com',
    'ggpht.com',
    'mzstatic.com',
    'dzcdn.net'
  ];
  
  const isAllowed = allowedHosts.some(host => hostname === host || hostname.endsWith('.' + host));
  if (!isAllowed) {
    res.status(403).json({ error: 'Forbidden: Domain not whitelisted for image proxying' });
    return;
  }

  const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB safety cap
  try {
    const httpLib = parsedUrl.protocol === 'https:' ? https : http;
    const proxyReq = httpLib.request(parsedUrl.toString(), { timeout: 8000 }, (proxyRes) => {
      if (proxyRes.statusCode && proxyRes.statusCode >= 400) {
        proxyRes.resume();
        if (!res.headersSent) {
          res.status(proxyRes.statusCode).json({ error: `Image server returned ${proxyRes.statusCode}` });
        }
        return;
      }

      const contentType = String(proxyRes.headers['content-type'] || '').toLowerCase();
      if (contentType && !contentType.startsWith('image/')) {
        proxyRes.resume();
        if (!res.headersSent) {
          res.status(415).json({ error: 'Upstream resource is not an image' });
        }
        return;
      }

      const contentLength = Number(proxyRes.headers['content-length'] || 0);
      if (contentLength > MAX_IMAGE_BYTES) {
        proxyRes.resume();
        if (!res.headersSent) {
          res.status(413).json({ error: 'Image too large' });
        }
        return;
      }
      
      res.setHeader('Content-Type', contentType || 'image/jpeg');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=86400');

      let received = 0;
      proxyRes.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > MAX_IMAGE_BYTES) {
          proxyReq.destroy();
          proxyRes.destroy();
          if (!res.writableEnded) res.end();
        }
      });
      proxyRes.pipe(res);
    });

    proxyReq.on('timeout', () => {
      proxyReq.destroy(new Error('Image proxy timeout'));
    });
    
    proxyReq.on('error', (e: any) => {
      console.error('[Image Proxy] HTTP error:', e?.message || e);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Proxy request failed' });
      } else if (!res.destroyed) {
        res.end();
      }
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        proxyReq.destroy();
      }
    });
    
    proxyReq.end();
  } catch (e) {
    console.error('[Image Proxy] Error:', e);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to proxy image' });
    }
  }
});

// Serve frontend static build if present (allows friends to open full app directly from link)
const possibleClientPaths = [
  path.resolve(__dirname.replace('app.asar', 'app.asar.unpacked'), '../../client/dist'),
  path.resolve(__dirname, '../../client/dist'),
  path.resolve(__dirname, '../client/dist'),
  path.resolve(__dirname, '../../../client/dist'),
  path.resolve(process.cwd(), '../client/dist'),
  path.resolve(process.cwd(), 'client/dist'),
  path.resolve(process.cwd(), 'resources/app.asar.unpacked/client/dist'),
  path.resolve(process.cwd(), 'resources/app.asar/client/dist'),
];

const clientDistPath = possibleClientPaths.find(p => fs.existsSync(p));

if (clientDistPath) {
  console.log(`[Server] Serving frontend client static build from ${clientDistPath}`);
  app.use(express.static(clientDistPath, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html') || filePath.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  }));
  app.use('/assets', express.static(path.join(clientDistPath, 'assets'), {
    maxAge: '1y',
    immutable: true
  }));
  app.get('*', (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api')) return next();
    // Do not serve index.html for missing static files/chunks
    if (req.path.startsWith('/assets/') || req.path.endsWith('.js') || req.path.endsWith('.css') || req.path.endsWith('.wasm')) {
      res.status(404).send('Asset not found');
      return;
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(clientDistPath, 'index.html'));
  });
} else {
  // Root status page fallback if client/dist is not built
  app.get('/', (req, res) => {
    res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Singularity Player Server</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
      </head>
      <body style="font-family: system-ui, -apple-system, sans-serif; text-align: center; margin: 0; padding: 40px 20px; background: #0f172a; color: #f8fafc; min-height: 100vh; display: flex; flex-direction: column; justify-content: center; align-items: center; box-sizing: border-box;">
        <div style="background: #1e293b; border: 1px solid #334155; padding: 40px; border-radius: 16px; max-width: 480px; width: 100%; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
          <h1 style="color: #a855f7; font-size: 2rem; margin: 0 0 10px 0;">Singularity Server</h1>
          <p style="font-size: 1rem; color: #94a3b8; margin: 0 0 24px 0; line-height: 1.5;">Your 24/7 Music Backend is Online & Ready to Stream!</p>
          <div style="display: inline-block; padding: 10px 20px; background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.3); border-radius: 8px; font-family: monospace; color: #34d399; font-weight: 600;">
            Status: ONLINE 🚀
          </div>
        </div>
      </body>
      </html>
    `);
  });
}

// Health check with process pool stats
app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    message: 'Music Platform API server is running.',
    processPool: {
      active: ytdlpPool.getActiveCount(),
      queued: ytdlpPool.getQueuedCount(),
    }
  });
});

// Global error handler — don't leak internal error details
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error('Unhandled Server Error:', err);
  res.status(err.status || 500).json({
    error: process.env.NODE_ENV === 'production' ? 'Internal Server Error' : (err.message || 'Internal Server Error')
  });
});

// Start server
let keepAliveInterval: ReturnType<typeof setInterval> | null = null;
const server = app.listen(PORT, async () => {
  console.log(`[Server] Running on http://localhost:${PORT}`);
  console.log(`[Server] CORS origins: ${allowAllOrigins ? '* (all origins allowed)' : allowedOrigins.join(', ')}`);
  await ensureYtDlpBinary();
  preWarmClient();
  checkCookieHealth().catch(() => {});

  // Self-pinging keep-alive mechanism to prevent Render spin-down
  const PUBLIC_URL = process.env.PUBLIC_URL;
  if (PUBLIC_URL) {
    const pingIntervalMs = 10 * 60 * 1000; // ping every 10 minutes
    console.log(`[Keep-Alive] Configured to self-ping ${PUBLIC_URL} every 10 minutes`);
    keepAliveInterval = setInterval(() => {
      const healthUrl = `${PUBLIC_URL.replace(/\/$/, '')}/api/health`;
      console.log(`[Keep-Alive] Sending self-ping to ${healthUrl}...`);
      
      const clientLib = healthUrl.startsWith('https') ? https : http;
      const req = clientLib.get(healthUrl, { timeout: 10000 }, (res) => {
        res.resume(); // drain response body to free socket
        console.log(`[Keep-Alive] Self-ping status code: ${res.statusCode}`);
      });
      req.on('timeout', () => req.destroy(new Error('Keep-alive timeout')));
      req.on('error', (err) => {
        console.error('[Keep-Alive] Self-ping failed:', err.message);
      });
    }, pingIntervalMs);
    keepAliveInterval.unref?.();
  } else {
    console.log('[Keep-Alive] PUBLIC_URL not set. Self-pinging is disabled.');
  }
});

// Graceful shutdown
let shuttingDown = false;
const gracefulShutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Server] ${signal} received — shutting down gracefully`);
  if (keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }
  const forceTimer = setTimeout(() => process.exit(0), 5000);
  forceTimer.unref?.();
  server.close(() => {
    console.log('[Server] HTTP server closed.');
    clearTimeout(forceTimer);
    process.exit(0);
  });
  try {
    ytdlpPool.shutdownAll();
  } catch (err) {
    console.error('[Server] Error shutting down yt-dlp process pool:', err);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
