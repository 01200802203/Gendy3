#!/usr/bin/env node
/**
 * One-command automated deployment script for Gendy (Al-Jundi) on Cloudflare Pages + D1 + R2.
 *
 * Usage:
 *   npm run deploy:cloudflare
 *
 * Optional flags:
 *   --project <name>   Cloudflare Pages project name (default: gendy-platform)
 *   --db <name>        D1 database name (default: gendy-db)
 *   --bucket <name>    Optional R2 bucket name (only used with --with-r2; R2 requires a card on Cloudflare)
 *   --with-r2          Also create/bind Cloudflare R2 (default: false — uses free D1 media fallback, zero card needed)
 *   --keep-secrets     Do not regenerate/overwrite existing SESSION_SECRET & TEACHER_SETUP_CODE
 *
 * Security:
 *   - Uses official Cloudflare OAuth (`wrangler login`) — never asks for passwords or API tokens in chat.
 *   - Generates CSPRNG secrets locally and pipes them directly into Cloudflare Pages Secrets via stdin.
 *   - Never writes secrets or account-specific IDs into committed files.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WRANGLER_PATH = path.join(ROOT, 'wrangler.toml');
const MIGRATION_0001 = path.join(ROOT, 'migrations', '0001_initial.sql');
const NPX_CMD = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const NPM_CMD = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function getArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1].trim();
  return fallback;
}

const PROJECT_NAME = getArg('--project', process.env.CF_PAGES_PROJECT || 'gendy-platform');
const DB_NAME = getArg('--db', process.env.CF_D1_NAME || 'gendy-db');
const BUCKET_NAME = getArg('--bucket', process.env.CF_R2_BUCKET || 'gendy-media');
const WITH_R2 = process.argv.includes('--with-r2');
const KEEP_SECRETS = process.argv.includes('--keep-secrets');
const RP_NAME = process.env.WEBAUTHN_RP_NAME?.trim() || 'Al-Jundi';

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: options.capture ? ['pipe', 'pipe', 'pipe'] : options.input !== undefined ? ['pipe', 'inherit', 'inherit'] : 'inherit',
    input: options.input,
    shell: process.platform === 'win32',
    env: process.env,
  });
  if (res.error) throw res.error;
  if (!options.allowFail && res.status !== 0) {
    const detail = options.capture ? (res.stderr || res.stdout || '').trim() : '';
    throw new Error(`Command failed (${cmd} ${args.join(' ')})${detail ? `:\n${detail}` : ''}`);
  }
  return res;
}

function wrangler(args, options = {}) {
  return run(NPX_CMD, ['--yes', 'wrangler', ...args], options);
}

function extractJson(text) {
  const trimmed = (text || '').trim();
  const startArr = trimmed.indexOf('[');
  const startObj = trimmed.indexOf('{');
  let start = -1;
  if (startArr !== -1 && startObj !== -1) start = Math.min(startArr, startObj);
  else start = startArr !== -1 ? startArr : startObj;
  if (start === -1) return null;
  try {
    return JSON.parse(trimmed.slice(start));
  } catch {
    return null;
  }
}

function generateSessionSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

function generateSetupCode() {
  const raw = crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'A').slice(0, 12).toUpperCase();
  return `GJ-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

async function ensureAuth() {
  console.log('\n[1/7] Checking Cloudflare authorization...');
  const check = wrangler(['whoami'], { capture: true, allowFail: true });
  const output = `${check.stdout || ''}\n${check.stderr || ''}`;
  if (check.status === 0 && !/not authenticated|please run/i.test(output)) {
    console.log('✓ Already authenticated with Cloudflare.');
    return;
  }
  console.log('Opening official Cloudflare OAuth authorization in your browser...');
  console.log('Please approve access in the Cloudflare page that opens.');
  wrangler(['login']);
  console.log('✓ Cloudflare authorization completed.');
}

function ensureD1Database() {
  console.log(`\n[2/7] Ensuring D1 database "${DB_NAME}" exists...`);
  const listRes = wrangler(['d1', 'list', '--json'], { capture: true, allowFail: true });
  const list = listRes.status === 0 ? extractJson(listRes.stdout) : null;
  if (Array.isArray(list)) {
    const existing = list.find((db) => db && db.name === DB_NAME && (db.uuid || db.id));
    if (existing) {
      const id = existing.uuid || existing.id;
      console.log(`✓ Found existing D1 database "${DB_NAME}" (${id}).`);
      return id;
    }
  }

  const createRes = wrangler(['d1', 'create', DB_NAME, '--json'], { capture: true, allowFail: true });
  const created = createRes.status === 0 ? extractJson(createRes.stdout) : null;
  if (created && (created.uuid || created.id)) {
    const id = created.uuid || created.id;
    console.log(`✓ Created D1 database "${DB_NAME}" (${id}).`);
    return id;
  }

  // Fallback for Wrangler versions without --json on create
  const createText = `${createRes.stdout || ''}\n${createRes.stderr || ''}`;
  const matchUuid = createText.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (matchUuid) {
    console.log(`✓ Created D1 database "${DB_NAME}" (${matchUuid[0]}).`);
    return matchUuid[0];
  }

  throw new Error(`Could not create or find D1 database "${DB_NAME}".\n${createText}`);
}

function runD1Migrations() {
  console.log(`\n[3/7] Applying idempotent schema migration to "${DB_NAME}"...`);
  if (!fs.existsSync(MIGRATION_0001)) {
    throw new Error('Missing migrations/0001_initial.sql');
  }
  wrangler(['d1', 'execute', DB_NAME, '--remote', '--file=./migrations/0001_initial.sql', '--yes']);
  console.log('✓ D1 schema & 32 Egyptian grades are ready.');
}

function ensureR2Bucket() {
  console.log(`\n[4/7] Checking optional R2 bucket "${BUCKET_NAME}"...`);
  if (!WITH_R2) {
    console.log('✓ Skipping R2 (no credit card needed). Uploads up to 1 MB automatically use free D1 storage.');
    return false;
  }
  const listRes = wrangler(['r2', 'bucket', 'list'], { capture: true, allowFail: true });
  if (listRes.status === 0 && (listRes.stdout || '').includes(BUCKET_NAME)) {
    console.log(`✓ Found existing R2 bucket "${BUCKET_NAME}".`);
    return true;
  }
  const createRes = wrangler(['r2', 'bucket', 'create', BUCKET_NAME], { capture: true, allowFail: true });
  const combined = `${createRes.stdout || ''}\n${createRes.stderr || ''}`;
  if (createRes.status === 0 || /already exists/i.test(combined)) {
    console.log(`✓ R2 bucket "${BUCKET_NAME}" is ready.`);
    return true;
  }
  console.warn(`! R2 could not be created (likely requires a billing profile on Cloudflare). Continuing with free D1 media storage instead.`);
  return false;
}

function ensurePagesProject() {
  console.log(`\n[5/7] Ensuring Cloudflare Pages project "${PROJECT_NAME}" exists...`);
  const listRes = wrangler(['pages', 'project', 'list'], { capture: true, allowFail: true });
  if (listRes.status === 0 && (listRes.stdout || '').includes(PROJECT_NAME)) {
    console.log(`✓ Found existing Pages project "${PROJECT_NAME}".`);
    return;
  }
  const createRes = wrangler(
    ['pages', 'project', 'create', PROJECT_NAME, '--production-branch=main'],
    { capture: true, allowFail: true }
  );
  const combined = `${createRes.stdout || ''}\n${createRes.stderr || ''}`;
  if (createRes.status === 0 || /already exists/i.test(combined)) {
    console.log(`✓ Pages project "${PROJECT_NAME}" is ready.`);
    return;
  }
  throw new Error(`Could not create Pages project "${PROJECT_NAME}":\n${combined}`);
}

function configureSecrets() {
  console.log('\n[6/7] Configuring encrypted Cloudflare Pages Secrets...');
  if (KEEP_SECRETS) {
    console.log('✓ Keeping existing secrets (--keep-secrets).');
    return null;
  }
  const sessionSecret = process.env.SESSION_SECRET?.trim() || generateSessionSecret();
  const setupCode = process.env.TEACHER_SETUP_CODE?.trim() || generateSetupCode();

  wrangler(['pages', 'secret', 'put', 'SESSION_SECRET', '--project-name', PROJECT_NAME], {
    input: `${sessionSecret}\n`,
  });
  wrangler(['pages', 'secret', 'put', 'TEACHER_SETUP_CODE', '--project-name', PROJECT_NAME], {
    input: `${setupCode}\n`,
  });
  console.log('✓ SESSION_SECRET and TEACHER_SETUP_CODE stored securely as Cloudflare Secrets.');
  return setupCode;
}

function buildDeployWranglerToml(databaseId, includeR2) {
  const r2Block = includeR2
    ? `
[[r2_buckets]]
binding = "MEDIA"
bucket_name = "${BUCKET_NAME}"
`
    : '';
  return `name = "${PROJECT_NAME}"
compatibility_date = "2026-01-15"
pages_build_output_dir = "dist"

[vars]
WEBAUTHN_RP_NAME = "${RP_NAME}"

[[d1_databases]]
binding = "DB"
database_name = "${DB_NAME}"
database_id = "${databaseId}"
migrations_dir = "migrations"
${r2Block}`;
}

async function main() {
  if (!fs.existsSync(WRANGLER_PATH)) {
    throw new Error('wrangler.toml not found in project root.');
  }

  await ensureAuth();
  const databaseId = ensureD1Database();
  runD1Migrations();
  const r2Ready = ensureR2Bucket();
  ensurePagesProject();
  const generatedSetupCode = configureSecrets();

  console.log('\n[7/7] Building frontend & deploying to Cloudflare Pages...');
  run(NPM_CMD, ['run', 'build']);

  const originalWranglerToml = fs.readFileSync(WRANGLER_PATH, 'utf8');
  let deployedUrl = null;
  try {
    // Write real bindings temporarily for deploy, then restore clean committed wrangler.toml
    fs.writeFileSync(WRANGLER_PATH, buildDeployWranglerToml(databaseId, r2Ready), 'utf8');
    const deployRes = wrangler(
      ['pages', 'deploy', 'dist', '--project-name', PROJECT_NAME, '--branch=main', '--commit-dirty=true'],
      { capture: true }
    );
    const out = `${deployRes.stdout || ''}\n${deployRes.stderr || ''}`;
    console.log(out);
    const urls = out.match(/https:\/\/[a-z0-9.-]+\.pages\.dev/gi) || [];
    deployedUrl = urls[urls.length - 1] || `https://${PROJECT_NAME}.pages.dev`;
  } finally {
    fs.writeFileSync(WRANGLER_PATH, originalWranglerToml, 'utf8');
  }

  console.log('\n============================================================');
  console.log('Deployment completed!');
  console.log(`Live URL: ${deployedUrl}`);
  if (generatedSetupCode) {
    console.log(`TEACHER_SETUP_CODE (save privately & give to teacher): ${generatedSetupCode}`);
  }
  console.log('WebAuthn RP ID & Origin auto-detect automatically from the live HTTPS URL.');
  console.log('============================================================\n');

  // Best-effort health check against the newly deployed URL
  try {
    const res = await fetch(`${deployedUrl}/api/health`);
    if (res.ok) {
      const data = await res.json();
      console.log('Health check:', JSON.stringify(data));
    }
  } catch {
    console.log('Note: Health check timed out; give Cloudflare a few seconds to propagate and open the URL above.');
  }
}

main().catch((err) => {
  console.error('\n[Deploy Failed]', err instanceof Error ? err.message : err);
  process.exit(1);
});
