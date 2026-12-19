import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import cors from "cors";
import cookieParser from "cookie-parser";
import compression from "compression";
import { createServer as createViteServer } from "vite";

import apiRouter, { stopOrderSyncCron } from './src/server/api';
import { closeDbPool } from './src/db/index';
import { isAllowedOrigin } from './src/middleware/auth';
import { sitemapHandler, robotsHandler } from './src/server/sitemap';
import { renderSeoHtml } from './src/server/seoHtml';

function resolveAppRoot(): string {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'dist', 'index.html')) || fs.existsSync(path.join(cwd, 'index.html'))) {
    return cwd;
  }
  const scriptParent = path.resolve(path.dirname(process.argv[1] || ''), '..');
  if (fs.existsSync(path.join(scriptParent, 'dist', 'index.html')) || fs.existsSync(path.join(scriptParent, 'index.html'))) {
    return scriptParent;
  }
  return cwd;
}

type ListenTarget =
  | { kind: 'tcp'; port: number; host: string }
  | { kind: 'socket'; path: string };

function getListenTarget(): ListenTarget {
  const raw = (process.env.PORT || '').trim();
  const host = process.env.HOST || '0.0.0.0';

  if (!raw) {
    return { kind: 'tcp', port: 3000, host };
  }

  // Support LiteSpeed (lsnode) / Passenger Unix domain sockets and Windows named pipes
  if (raw.startsWith('/') || raw.startsWith('\\\\.\\pipe\\')) {
    return { kind: 'socket', path: raw };
  }

  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535 || !/^\d+$/.test(raw)) {
    console.warn(`[Server] Invalid PORT "${raw}", falling back to 3000`);
    return { kind: 'tcp', port: 3000, host };
  }
  return { kind: 'tcp', port: parsed, host };
}

// Keep process resilient against stray background promise rejections
process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Process] Uncaught Exception:', err);
  // Exit so process manager / container orchestrator can cleanly restart on fatal corruption
  process.exit(1);
});

async function startServer() {
  const app = express();
  const target = getListenTarget();
  const appRoot = resolveAppRoot();

  // Trust reverse proxy headers (Cloud Run, Nginx, Render, Railway, Cloudflare)
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Lightweight health check endpoints placed BEFORE redirects, compression, and auth
  const healthHandler = (_req: express.Request, res: express.Response) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      status: "ok",
      uptime: Math.floor(process.uptime()),
      time: new Date().toISOString(),
    });
  };
  app.get(["/api/health", "/health", "/healthz"], healthHandler);

  // High-performance gzip/deflate compression
  app.use(compression({
    level: 6,
    threshold: 1024,
    filter: (req, res) => {
      if (req.headers['x-no-compression']) return false;
      if (req.headers['upgrade'] === 'websocket') return false;
      // In dev mode, let Vite middleware stream modules directly without compression overhead
      if (process.env.NODE_ENV !== 'production' && (req.path.startsWith('/@') || req.path.startsWith('/node_modules') || req.path.startsWith('/src/'))) {
        return false;
      }
      return compression.filter(req, res);
    }
  }));

  // Restrict CORS to trusted origins only
  app.use(cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
  }));

  app.use(cookieParser());

  // Body parser middlewares
  app.use(express.json({
    limit: '20mb',
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    },
  }));
  app.use(express.urlencoded({ extended: true, limit: '20mb' }));

  // Mount SMM API Router
  app.use('/api', apiRouter);

  // Catch-all for undefined /api/* routes so they NEVER fall through to HTML/Vite
  app.all('/api/*', (req, res) => {
    res.status(404).json({ error: `API route ${req.method} ${req.path} not found.` });
  });

  // SEO Dynamic Sitemap & Robots.txt Routes (always evaluated before static middleware)
  app.get('/sitemap.xml', (req, res, next) => {
    Promise.resolve(sitemapHandler(req, res)).catch(next);
  });
  app.get('/robots.txt', (req, res, next) => {
    Promise.resolve(robotsHandler(req, res)).catch(next);
  });

  // Static assets serving with explicit favicon & PWA icon caching
  const publicPath = path.join(appRoot, 'public');
  if (fs.existsSync(publicPath)) {
    app.use(express.static(publicPath, {
      index: false,
      maxAge: '1d',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.ico')) {
          res.setHeader('Content-Type', 'image/x-icon');
          res.setHeader('Cache-Control', 'public, max-age=86400');
        } else if (filePath.endsWith('.svg')) {
          res.setHeader('Content-Type', 'image/svg+xml');
          res.setHeader('Cache-Control', 'public, max-age=86400');
        } else if (filePath.endsWith('.png')) {
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('Cache-Control', 'public, max-age=86400');
        } else if (filePath.endsWith('.webmanifest')) {
          res.setHeader('Content-Type', 'application/manifest+json');
          res.setHeader('Cache-Control', 'public, max-age=86400');
        }
      }
    }));
  }

  const isHtmlPageRequest = (req: express.Request) => {
    if (req.method !== 'GET') return false;
    const p = req.path || '/';
    if (
      p === '/api' ||
      p.startsWith('/api/') ||
      p.startsWith('/@') ||
      p.startsWith('/src/') ||
      p.startsWith('/node_modules/') ||
      p.startsWith('/assets/')
    ) {
      return false;
    }
    // Skip requests with file extensions (e.g. .js, .css, .png, .svg, .ico, .map) or Vite internal queries
    if (/\.[a-zA-Z0-9]{1,8}$/.test(p)) return false;
    const rawUrl = req.originalUrl || '';
    if (rawUrl.includes('html-proxy') || rawUrl.includes('?import') || rawUrl.includes('direct')) {
      return false;
    }
    const accept = req.headers.accept || '';
    return accept.includes('text/html') || accept.includes('*/*') || accept === '';
  };

  // Vite middleware setup for assets/front-end rendering
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });

    app.use(async (req, res, next) => {
      if (!isHtmlPageRequest(req)) return next();
      try {
        const indexPath = path.join(appRoot, 'index.html');
        let rawHtml = fs.readFileSync(indexPath, 'utf-8');
        rawHtml = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        const { statusCode, noIndex, html } = await renderSeoHtml(req, rawHtml);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        if (noIndex) {
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
        res.status(statusCode).end(html);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distPath = path.join(appRoot, 'dist');
    const distIndexPath = path.join(distPath, 'index.html');
    const fallbackIndexPath = path.join(appRoot, 'index.html');
    const distTemplate = fs.existsSync(distIndexPath)
      ? fs.readFileSync(distIndexPath, 'utf-8')
      : fs.existsSync(fallbackIndexPath)
        ? fs.readFileSync(fallbackIndexPath, 'utf-8')
        : '';

    if (!distTemplate) {
      console.warn(`[Server] Warning: dist/index.html not found in ${appRoot}. Run "npm run build" before starting in production.`);
    }

    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath, {
        index: false,
        maxAge: '1d',
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
          }
        }
      }));
    }

    app.get('*', async (req, res) => {
      if (!isHtmlPageRequest(req)) {
        res.status(404).end('Not Found');
        return;
      }
      if (!distTemplate) {
        res.status(503).send('Application build not found. Please run build and restart.');
        return;
      }
      try {
        const rawUrl = req.originalUrl || req.url || '/';
        const [p, queryPart] = rawUrl.split('?');
        const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim().toLowerCase();
        const cleanPath = p.length > 1 && p.endsWith('/') ? p.replace(/\/+$/, '') : p;
        if (rawHost === 'securesmm.in' || (cleanPath !== p && (rawHost === 'www.securesmm.in' || rawHost === 'securesmm.in'))) {
          const qs = queryPart ? `?${queryPart}` : '';
          res.redirect(301, `https://www.securesmm.in${cleanPath}${qs}`);
          return;
        }
        const { statusCode, noIndex, html } = await renderSeoHtml(req, distTemplate);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        if (noIndex) {
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
        res.status(statusCode).send(html);
      } catch (err) {
        console.error('[SSR Fallback] renderSeoHtml failed, serving SPA shell:', err);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        res.status(200).send(distTemplate);
      }
    });
  }

  // Global Error Handler covering both API and HTML requests
  app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[Server Error]', err?.message || err);
    if (res.headersSent) return;
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      res.status(err?.status || 500).json({ error: err?.message || 'Internal Server Error' });
      return;
    }
    res.status(err?.status || 500).send('Internal Server Error');
  });

  const listenLabel = target.kind === 'socket' ? `unix:${target.path}` : `http://${target.host}:${target.port}`;
  const onListen = () => {
    console.log(`Full-Stack SMM Panel Server running on ${listenLabel} (mode=${process.env.NODE_ENV || 'development'})`);
  };
  const server =
    target.kind === 'socket'
      ? app.listen(target.path, onListen)
      : app.listen(target.port, target.host, onListen);

  // Prevent intermittent 502 Bad Gateway errors behind reverse proxies (Nginx / Cloud Run / LiteSpeed / ALB)
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`[Server Listen Error] Failed to bind ${listenLabel}:`, err.code || err.message);
    process.exit(1);
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}. Shutting down gracefully...`);
    stopOrderSyncCron();

    const forceExitTimer = setTimeout(() => {
      console.warn('[Server] Forced exit after shutdown timeout.');
      process.exit(0);
    }, 10000);
    forceExitTimer.unref?.();

    server.close(async () => {
      try {
        await closeDbPool();
      } catch (err) {
        console.warn('[Server] Error closing database pool:', err);
      }
      clearTimeout(forceExitTimer);
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('[Server Fatal Startup Error]:', err);
  process.exit(1);
});
