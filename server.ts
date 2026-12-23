import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { handleApiRequest } from './shared/api.ts';
import type { GendyRuntimeEnv } from './shared/db.ts';
import { createLocalMediaAdapter, createNodeSqliteAdapter } from './server/adapters.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = __dirname;

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DATABASE_PATH || path.join(ROOT_DIR, 'data', 'gendy.sqlite');
const MEDIA_DIR = process.env.MEDIA_STORAGE_DIR || path.join(ROOT_DIR, 'data', 'media');
const MIGRATION_PATH = path.join(ROOT_DIR, 'migrations', '0001_initial.sql');
const ZIP_OUTPUT_PATH = path.join(ROOT_DIR, 'dist-export', 'gendy-platform.zip');

const runtimeEnv: GendyRuntimeEnv = {
  DB: createNodeSqliteAdapter(DB_PATH, MIGRATION_PATH),
  MEDIA: createLocalMediaAdapter(MEDIA_DIR),
  SESSION_SECRET: process.env.SESSION_SECRET,
  TEACHER_SETUP_CODE: process.env.TEACHER_SETUP_CODE,
  WEBAUTHN_RP_NAME: process.env.WEBAUTHN_RP_NAME || 'Al-Jundi',
  WEBAUTHN_RP_ID: process.env.WEBAUTHN_RP_ID,
  WEBAUTHN_ORIGIN: process.env.WEBAUTHN_ORIGIN,
};

const app = express();
app.set('trust proxy', 1);

// Teacher-downloadable / standalone clean project ZIP endpoint (contains NO secrets, NO DB data, NO node_modules)
app.get('/api/system/export-zip', async (_req, res) => {
  try {
    const scriptPath = path.join(ROOT_DIR, 'scripts', 'package-zip.py');
    if (!fs.existsSync(ZIP_OUTPUT_PATH) && fs.existsSync(scriptPath)) {
      fs.mkdirSync(path.dirname(ZIP_OUTPUT_PATH), { recursive: true });
      spawnSync('python3', [scriptPath], { cwd: ROOT_DIR, stdio: 'pipe' });
    }
    if (!fs.existsSync(ZIP_OUTPUT_PATH)) {
      res.status(404).json({ error: 'ملف الحزمة غير متوفر حاليًا' });
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="gendy-platform.zip"');
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(ZIP_OUTPUT_PATH).pipe(res);
  } catch (err) {
    console.error('[ZIP Export Error]', err);
    res.status(500).json({ error: 'تعذر تجهيز ملف ZIP' });
  }
});

// Bridge all /api/* requests to the exact same Cloudflare-compatible Fetch handler
app.all('/api/*', async (req, res) => {
  try {
    const protocol = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'http';
    const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host') || `localhost:${PORT}`;
    const fullUrl = `${protocol}://${host}${req.originalUrl}`;

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else {
        headers.set(k, v);
      }
    }

    const hasBody = !['GET', 'HEAD'].includes(req.method.toUpperCase());
    let bodyBuf: Buffer | undefined;
    if (hasBody) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      bodyBuf = Buffer.concat(chunks);
    }

    const webReq = new Request(fullUrl, {
      method: req.method,
      headers,
      body: hasBody && bodyBuf ? (new Uint8Array(bodyBuf) as BodyInit) : undefined,
    });

    const webRes = await handleApiRequest(webReq, runtimeEnv);
    res.status(webRes.status);
    webRes.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    const out = Buffer.from(await webRes.arrayBuffer());
    res.send(out);
  } catch (err) {
    console.error('[Express API Bridge Error]', err);
    res.status(500).json({ error: 'خطأ في تشغيل الخادم' });
  }
});

const isProduction = process.env.NODE_ENV === 'production';

async function start() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Gendy platform server listening on http://0.0.0.0:${PORT}`);
  });
}

start();
