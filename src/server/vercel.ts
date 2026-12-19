import "dotenv/config";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import compression from "compression";

import fs from "fs";
import path from "path";
import apiRouter from './api';
import { isAllowedOrigin } from '../middleware/auth';
import { renderSeoHtml } from './seoHtml';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Lightweight health check endpoints
app.get(["/api/health", "/health", "/healthz"], (_req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ status: "ok", uptime: Math.floor(process.uptime()), time: new Date().toISOString() });
});

// Compress JSON/API payloads for faster mobile network delivery
app.use(compression({ level: 6, threshold: 1024 }));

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
app.use(express.json({
  limit: '20mb',
  verify: (req: any, _res, buf) => {
    req.rawBody = buf;
  },
}));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// Mount router under /api
app.use('/api', apiRouter);

// Browser HTML page navigation SSR SEO injector (preserves API JSON endpoints)
app.get('*', async (req, res, next) => {
  const rawUrl = req.originalUrl || req.url || '/';
  const [p, queryPart] = rawUrl.split('?');
  const accept = String(req.headers.accept || '');
  const wantsHtml = !accept || accept.includes('text/html') || accept.includes('*/*');
  if (
    p === '/api' ||
    p.startsWith('/api/') ||
    p === '/sitemap.xml' ||
    p === '/robots.txt' ||
    /\.[a-zA-Z0-9]{1,8}$/.test(p) ||
    !wantsHtml
  ) {
    return next();
  }

  // Canonicalize apex domain (securesmm.in -> www.securesmm.in) and strip trailing slashes on subpages
  const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim().toLowerCase();
  const cleanPath = p.length > 1 && p.endsWith('/') ? p.replace(/\/+$/, '') : p;
  if (rawHost === 'securesmm.in' || (cleanPath !== p && (rawHost === 'www.securesmm.in' || rawHost === 'securesmm.in'))) {
    const qs = queryPart ? `?${queryPart}` : '';
    return res.redirect(301, `https://www.securesmm.in${cleanPath}${qs}`);
  }

  const candidatePaths = [
    path.join(process.cwd(), 'dist', 'index.html'),
    path.join(process.cwd(), 'index.html'),
  ];
  const templatePath = candidatePaths.find((candidate) => fs.existsSync(candidate));
  if (!templatePath) {
    return next();
  }

  try {
    const templateHtml = fs.readFileSync(templatePath, 'utf-8');
    const { statusCode, noIndex, html } = await renderSeoHtml(req, templateHtml);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    if (noIndex) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    }
    res.status(statusCode).send(html);
  } catch (err) {
    next(err);
  }
});

// Fallback mount under / for relative serverless routing
app.use('/', (req, res, next) => {
  if (req.path === '/api' || req.path.startsWith('/api/')) {
    return next();
  }
  next();
}, apiRouter);

// Catch-all for undefined /api/* routes
app.all('/api/*', (req, res) => {
  res.status(404).json({ error: `API route ${req.method} ${req.path} not found.` });
});

// Global Error Handler
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error('[Vercel Serverless Error]', err);
  res.status(err.status || 500).json({ error: err.message || 'Internal Server Error' });
});

export default app;
