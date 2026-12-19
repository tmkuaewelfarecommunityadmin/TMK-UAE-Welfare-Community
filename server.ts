import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { runWithCorrelationId } from './src/server/audit.ts';
import { createApiRouter } from './src/server/routes.ts';
import { validateSessionSecretForStartup } from './src/server/crypto.ts';
import { ensureReferenceData } from './src/server/seed.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UUID_V4_OR_ANY_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function startServer() {
  validateSessionSecretForStartup();

  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const httpServer = http.createServer(app);

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  const smallJsonParser = express.json({ limit: '100kb' });
  const uploadJsonParser = express.json({ limit: '5mb' });
  const UPLOAD_JSON_PREFIXES = [
    '/api/public/assistance',
    '/api/assistance',
    '/api/contributions/payments',
    '/api/auth/profile',
    '/api/admin/site-config',
  ];
  app.use((req, res, next) => {
    const reqPath = (req.path || '').toLowerCase();
    const isUploadRoute =
      reqPath !== '/api/public/assistance/track' &&
      UPLOAD_JSON_PREFIXES.some((prefix) => reqPath === prefix || reqPath.startsWith(`${prefix}/`));
    return (isUploadRoute ? uploadJsonParser : smallJsonParser)(req, res, next);
  });

  app.use((req, res, next) => {
    const incomingReqId = req.headers['x-request-id']?.toString().trim();
    const correlationId =
      incomingReqId && UUID_V4_OR_ANY_REGEX.test(incomingReqId)
        ? incomingReqId
        : crypto.randomUUID();
    res.setHeader('X-Request-Id', correlationId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (process.env.NODE_ENV === 'production' && !req.path.startsWith('/api/attachments/')) {
      const directives = [
        "default-src 'self'",
        "script-src 'self' https://accounts.google.com",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob: https:",
        "media-src 'self' blob:",
        "connect-src 'self' https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com",
        "frame-src 'self' https://accounts.google.com",
        "worker-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ];
      res.setHeader('Content-Security-Policy', directives.join('; '));
    }
    runWithCorrelationId(correlationId, () => next());
  });

  // Cross-origin CSRF/CORS guard for state-changing API requests (never uses wildcard CORS)
  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return res.status(403).json({
          error: 'Forbidden: Cross-site state-changing request rejected.',
        });
      }
      const originHeader = req.headers.origin;
      if (originHeader) {
        try {
          const originHost = new URL(originHeader).host.toLowerCase();
          const expectedHosts = new Set<string>();
          const appEnv = (process.env.APP_ENV || '').trim().toLowerCase();
          const isDeployedEnv = appEnv === 'prod' || appEnv === 'stage' || appEnv === 'dev';
          const hasConfiguredAppUrl = Boolean(process.env.APP_URL?.trim());
          const forwardedHost = req.headers['x-forwarded-host']?.toString().split(',')[0]?.trim();
          const hostHeader = req.headers.host?.toString().trim();
          if (forwardedHost && !(isDeployedEnv && hasConfiguredAppUrl)) {
            expectedHosts.add(forwardedHost.toLowerCase());
          }
          if (hostHeader) expectedHosts.add(hostHeader.toLowerCase());
          if (process.env.APP_URL) {
            try {
              expectedHosts.add(new URL(process.env.APP_URL).host.toLowerCase());
            } catch {
              // Ignore malformed APP_URL
            }
          }
          if (!expectedHosts.has(originHost)) {
            return res.status(403).json({
              error: 'Forbidden: Cross-origin state-changing request rejected.',
            });
          }
        } catch {
          return res.status(403).json({ error: 'Forbidden: Invalid Origin header.' });
        }
      }
    }
    next();
  });

  app.use('/api', createApiRouter());

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr:
          process.env.DISABLE_HMR === 'true'
            ? false
            : {
                server: httpServer,
              },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Village Welfare Community Fund server listening on port ${port}`);
    void ensureReferenceData().catch((err) => {
      console.error('Initial reference/admin seed deferred until database is ready:', err);
    });
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
