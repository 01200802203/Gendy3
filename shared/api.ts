import type { GendyDb, GendyRuntimeEnv } from './db.ts';

type BoundEnv = Omit<GendyRuntimeEnv, 'DB'> & { DB: GendyDb };
import {
  bytesToBase64Url,
  constantTimeEqualString,
  generateId,
  hashPassword,
  randomToken,
  sha256Base64Url,
  utf8ToBytes,
  verifyPassword,
} from './crypto.ts';
import { verifyAssertionResponse, verifyRegistrationResponse } from './webauthn.ts';
import type {
  AttemptDetail,
  ExamKind,
  ExamRecord,
  ExamStatus,
  GradeItem,
  QuestionOption,
  QuestionRecord,
  QuestionType,
  ShowResultsMode,
  UserProfile,
} from './types.ts';
import {
  buildExamMonitoringCsv,
  buildExamMonitoringReport,
  buildMonitoringStudents,
  buildMonitoringStudentsCsv,
  buildSafeDatabaseBackup,
  buildStudentDetailedReport,
  buildStudentReportCsv,
} from './monitoring.ts';

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const SESSION_DURATION_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const CHALLENGE_DURATION_MS = 1000 * 60 * 5; // 5 minutes
const VERIFICATION_DURATION_MS = 1000 * 60 * 5; // 5 minutes
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_UPLOAD_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
]);

function nowIso(): string {
  return new Date().toISOString();
}

function futureIso(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, 'تنسيق البيانات المرسلة غير صالح');
  }
}

function normalizeIdentifier(input: unknown): string {
  return String(input ?? '').trim().toLowerCase();
}

function cleanString(input: unknown, maxLen = 500): string {
  return String(input ?? '').trim().slice(0, maxLen);
}

function requirePasswordStrength(password: unknown): string {
  const pwd = String(password ?? '');
  if (pwd.length < 8) {
    throw new HttpError(400, 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل');
  }
  if (pwd.length > 128) {
    throw new HttpError(400, 'كلمة المرور طويلة جدًا');
  }
  return pwd;
}

const SAFE_HOSTNAME_RE = /^(localhost|127\.0\.0\.1|(\d{1,3}\.){3}\d{1,3}|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+)$/i;

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1';
}

function parseSafeOrigin(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!parsed.hostname || !SAFE_HOSTNAME_RE.test(parsed.hostname)) return null;
    if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function matchesRpId(hostname: string, rpId: string): boolean {
  const h = hostname.toLowerCase();
  const r = rpId.toLowerCase();
  return h === r || h.endsWith(`.${r}`);
}

function getOriginInfo(req: Request, env: GendyRuntimeEnv): { rpId: string; rpName: string; origins: string[] } {
  // Rely on the request URL origin (server.ts constructs it for Express behind proxy;
  // Cloudflare Pages Functions provide the authoritative deployment URL directly).
  const url = new URL(req.url);
  const effectiveOriginUrl = parseSafeOrigin(url.origin);

  const configuredOrigins = new Set<string>();
  const rawConfiguredOrigin = env.WEBAUTHN_ORIGIN?.trim() || '';
  if (rawConfiguredOrigin && rawConfiguredOrigin.toLowerCase() !== 'auto') {
    for (const part of rawConfiguredOrigin.split(',')) {
      const cleaned = part.trim().replace(/\/+$/, '');
      if (!cleaned) continue;
      const parsed = parseSafeOrigin(cleaned);
      if (!parsed) {
        throw new HttpError(400, `قيمة WEBAUTHN_ORIGIN غير صالحة: ${cleaned}`);
      }
      configuredOrigins.add(parsed.origin);
    }
  }

  const origins = new Set<string>(configuredOrigins);
  if (configuredOrigins.size === 0 && effectiveOriginUrl) {
    origins.add(effectiveOriginUrl.origin);
  }

  const headerOrigin = req.headers.get('origin')?.trim();
  if (headerOrigin) {
    const parsedHeader = parseSafeOrigin(headerOrigin);
    if (parsedHeader) {
      if (configuredOrigins.size > 0) {
        if (configuredOrigins.has(parsedHeader.origin)) {
          origins.add(parsedHeader.origin);
        }
      } else if (effectiveOriginUrl && parsedHeader.origin === effectiveOriginUrl.origin) {
        origins.add(parsedHeader.origin);
      }
    }
  }

  const rawRpId = env.WEBAUTHN_RP_ID?.trim().toLowerCase() || '';
  let rpId = '';
  if (rawRpId && rawRpId !== 'auto') {
    if (!SAFE_HOSTNAME_RE.test(rawRpId)) {
      throw new HttpError(400, 'قيمة WEBAUTHN_RP_ID غير صالحة — يجب أن تكون اسم نطاق فقط بدون https://');
    }
    rpId = rawRpId;
  } else if (effectiveOriginUrl) {
    rpId = effectiveOriginUrl.hostname.toLowerCase();
  } else if (configuredOrigins.size > 0) {
    rpId = new URL(Array.from(configuredOrigins)[0]).hostname.toLowerCase();
  }

  if (!rpId || origins.size === 0) {
    throw new HttpError(400, 'تعذر تحديد نطاق التحقق الحيوي (WebAuthn) تلقائيًا — يجب فتح المنصة عبر HTTPS أو localhost');
  }

  // Ensure every allowed origin matches the resolved WebAuthn RP ID
  for (const allowedOrigin of origins) {
    const host = new URL(allowedOrigin).hostname;
    if (!matchesRpId(host, rpId)) {
      throw new HttpError(400, 'نطاق WEBAUTHN_ORIGIN لا يطابق معرّف النطاق WEBAUTHN_RP_ID');
    }
  }

  const rpName = env.WEBAUTHN_RP_NAME?.trim() || 'Al-Jundi';
  return { rpId, rpName, origins: Array.from(origins) };
}

function extractBearerToken(req: Request): string | null {
  const auth = req.headers.get('authorization');
  if (!auth) return null;
  const parts = auth.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null;
  const token = parts[1].trim();
  return token || null;
}

interface AuthUser {
  id: string;
  full_name: string;
  identifier: string;
  email: string | null;
  phone: string | null;
  role: 'teacher' | 'student';
  status: 'active' | 'pending' | 'suspended';
  grade_id: string | null;
  grade_name_ar: string | null;
  track_ar: string | null;
  stage_ar: string | null;
  teacher_notes: string;
  created_at: string;
  last_login_at: string | null;
  session_id: string;
}

async function getAuthenticatedUser(req: Request, env: BoundEnv): Promise<AuthUser | null> {
  const token = extractBearerToken(req);
  if (!token) return null;
  const tokenHash = await sha256Base64Url(token);
  const row = await env.DB.prepare(
    `SELECT
       s.id AS session_id,
       s.expires_at AS session_expires_at,
       s.revoked_at AS session_revoked_at,
       s.last_seen_at AS session_last_seen_at,
       u.id, u.full_name, u.identifier, u.email, u.phone, u.role, u.status,
       u.grade_id, u.teacher_notes, u.created_at, u.last_login_at,
       g.name_ar AS grade_name_ar, g.track_ar, g.stage_ar
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     LEFT JOIN grades g ON g.id = u.grade_id
     WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first<AuthUser & { session_expires_at: string; session_revoked_at: string | null; session_last_seen_at: string | null }>();

  if (!row) return null;
  if (row.session_revoked_at) return null;
  if (Date.parse(row.session_expires_at) <= Date.now()) return null;
  if (row.status === 'suspended') {
    throw new HttpError(403, 'تم تعليق هذا الحساب من قِبل المعلم');
  }

  // Record server-side last_seen_at at most once per 60 seconds (protects D1 write quota)
  const lastSeenMs = row.session_last_seen_at ? Date.parse(row.session_last_seen_at) : 0;
  if (!Number.isFinite(lastSeenMs) || Date.now() - lastSeenMs >= 60000) {
    try {
      await env.DB.prepare(`UPDATE sessions SET last_seen_at = ? WHERE id = ?`)
        .bind(nowIso(), row.session_id)
        .run();
    } catch {
      // Non-fatal if an older schema has not yet applied 0005_monitoring.sql
    }
  }
  return row;
}

async function requireAuth(req: Request, env: BoundEnv): Promise<AuthUser> {
  const user = await getAuthenticatedUser(req, env);
  if (!user) throw new HttpError(401, 'يرجى تسجيل الدخول للمتابعة');
  return user;
}

async function requireTeacher(req: Request, env: BoundEnv): Promise<AuthUser> {
  const user = await requireAuth(req, env);
  if (user.role !== 'teacher') throw new HttpError(403, 'هذا الإجراء متاح للمعلم فقط');
  return user;
}

async function requireStudent(req: Request, env: BoundEnv): Promise<AuthUser> {
  const user = await requireAuth(req, env);
  if (user.role !== 'student') throw new HttpError(403, 'هذا الإجراء متاح للطلاب فقط');
  if (user.status !== 'active') throw new HttpError(403, 'حسابك قيد المراجعة أو غير مفعل');
  return user;
}

async function createSession(env: BoundEnv, userId: string, req: Request): Promise<{ token: string; expires_at: string }> {
  const token = randomToken(32);
  const tokenHash = await sha256Base64Url(token);
  const sessionId = generateId('ses');
  const createdAt = nowIso();
  const expiresAt = futureIso(SESSION_DURATION_MS);
  const userAgent = cleanString(req.headers.get('user-agent') || '', 250);
  const ipHint = cleanString(req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || '', 80);

  await env.DB.prepare(
    `INSERT INTO sessions (id, token_hash, user_id, user_agent, ip_hint, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(sessionId, tokenHash, userId, userAgent, ipHint, createdAt, createdAt, expiresAt)
    .run();

  return { token, expires_at: expiresAt };
}

async function logAudit(
  env: BoundEnv,
  actorId: string | null,
  actorRole: string | null,
  eventType: string,
  summaryAr: string,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO audit_logs (id, actor_id, actor_role, event_type, summary_ar, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(generateId('log'), actorId, actorRole, eventType, summaryAr, JSON.stringify(metadata), nowIso())
    .run();
}

async function enrichUserProfile(env: BoundEnv, user: AuthUser): Promise<UserProfile> {
  const profile: UserProfile = {
    id: user.id,
    full_name: user.full_name,
    identifier: user.identifier,
    email: user.email,
    phone: user.phone,
    role: user.role,
    status: user.status,
    grade_id: user.grade_id,
    grade_name_ar: user.grade_name_ar,
    track_ar: user.track_ar,
    stage_ar: user.stage_ar,
    created_at: user.created_at,
    last_login_at: user.last_login_at,
  };
  if (user.role === 'teacher') {
    const cred = await env.DB.prepare(
      `SELECT device_label, created_at FROM webauthn_credentials WHERE user_id = ? AND is_primary_bound = 1 LIMIT 1`
    )
      .bind(user.id)
      .first<{ device_label: string; created_at: string }>();
    profile.has_bound_device = Boolean(cred);
    profile.bound_device_label = cred?.device_label ?? null;
    profile.bound_device_created_at = cred?.created_at ?? null;
  }
  return profile;
}

async function consumeBiometricVerificationToken(
  env: BoundEnv,
  rawToken: unknown,
  allowedScopes: string[],
  expectedTeacherId?: string
): Promise<{ id: string; teacher_id: string; credential_id: string }> {
  const token = String(rawToken ?? '').trim();
  if (!token) {
    throw new HttpError(403, 'يتطلب هذا الإجراء التحقق البيومتري للمعلم من الجهاز المرتبط أولًا');
  }
  const tokenHash = await sha256Base64Url(token);
  const row = await env.DB.prepare(
    `SELECT id, teacher_id, credential_id, action_scope, expires_at, used_at
     FROM biometric_verifications
     WHERE token_hash = ?`
  )
    .bind(tokenHash)
    .first<{
      id: string;
      teacher_id: string;
      credential_id: string;
      action_scope: string;
      expires_at: string;
      used_at: string | null;
    }>();

  if (!row) {
    throw new HttpError(403, 'رمز التحقق البيومتري غير صالح');
  }
  if (row.used_at) {
    throw new HttpError(403, 'تم استخدام رمز التحقق البيومتري مسبقًا — يرجى التحقق مرة أخرى');
  }
  if (Date.parse(row.expires_at) <= Date.now()) {
    throw new HttpError(403, 'انتهت صلاحية رمز التحقق البيومتري — يرجى إعادة التحقق');
  }
  if (!allowedScopes.includes(row.action_scope)) {
    throw new HttpError(403, 'رمز التحقق البيومتري غير مخصص لهذا الإجراء');
  }
  if (expectedTeacherId && row.teacher_id !== expectedTeacherId) {
    throw new HttpError(403, 'رمز التحقق لا يخص حساب المعلم الحالي');
  }

  // Mark consumed atomically
  const update = await env.DB.prepare(
    `UPDATE biometric_verifications SET used_at = ? WHERE id = ? AND used_at IS NULL`
  )
    .bind(nowIso(), row.id)
    .run();
  if (update.meta?.changes === 0) {
    throw new HttpError(403, 'تم استهلاك رمز التحقق مسبقًا');
  }

  return { id: row.id, teacher_id: row.teacher_id, credential_id: row.credential_id };
}

function normalizeTextForComparison(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u0652]/g, '');
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function csvEscape(value: unknown): string {
  const raw = String(value ?? '');
  // Prevent CSV formula injection in Excel
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function mapQuestionRow(row: Record<string, unknown>, includeSecret: boolean): QuestionRecord {
  let options: QuestionOption[] = [];
  try {
    const parsed = JSON.parse(String(row.options_json ?? '[]'));
    if (Array.isArray(parsed)) options = parsed;
  } catch {
    options = [];
  }
  const imageKey = row.image_key ? String(row.image_key) : null;
  const q: QuestionRecord = {
    id: String(row.id),
    exam_id: String(row.exam_id),
    order_index: Number(row.order_index ?? 0),
    question_type: String(row.question_type) as QuestionType,
    prompt: String(row.prompt ?? ''),
    options,
    image_key: imageKey,
    image_url: imageKey ? `/api/media/${encodeURIComponent(imageKey)}` : null,
    points: Number(row.points ?? 1),
    auto_grade: Boolean(row.auto_grade),
  };
  if (includeSecret) {
    q.correct_answer = String(row.correct_answer ?? '');
    q.explanation = String(row.explanation ?? '');
  }
  return q;
}

async function fetchExamGradesMap(env: BoundEnv, examIds: string[]): Promise<Map<string, GradeItem[]>> {
  const map = new Map<string, GradeItem[]>();
  if (examIds.length === 0) return map;
  const placeholders = examIds.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT eg.exam_id, g.* FROM exam_grades eg INNER JOIN grades g ON g.id = eg.grade_id WHERE eg.exam_id IN (${placeholders}) ORDER BY g.level_order`
  )
    .bind(...examIds)
    .all<GradeItem & { exam_id: string }>();
  for (const r of results) {
    const list = map.get(r.exam_id) ?? [];
    list.push({
      id: r.id,
      track: r.track,
      stage: r.stage,
      level_order: r.level_order,
      name_ar: r.name_ar,
      stage_ar: r.stage_ar,
      track_ar: r.track_ar,
      branch_ar: r.branch_ar,
    });
    map.set(r.exam_id, list);
  }
  return map;
}

async function recomputeAttemptTotals(env: BoundEnv, attemptId: string, passPercent: number, markGradedIfDone = true): Promise<void> {
  const attempt = await env.DB.prepare(`SELECT exam_id, status FROM attempts WHERE id = ?`)
    .bind(attemptId)
    .first<{ exam_id: string; status: string }>();
  if (!attempt) return;

  const { results: questions } = await env.DB.prepare(
    `SELECT id, question_type, points, auto_grade FROM questions WHERE exam_id = ?`
  )
    .bind(attempt.exam_id)
    .all<{ id: string; question_type: string; points: number; auto_grade: number }>();

  const { results: answers } = await env.DB.prepare(
    `SELECT question_id, points_awarded FROM attempt_answers WHERE attempt_id = ?`
  )
    .bind(attemptId)
    .all<{ question_id: string; points_awarded: number | null }>();

  const answerMap = new Map<string, number | null>();
  for (const a of answers) {
    answerMap.set(a.question_id, a.points_awarded);
  }

  let totalPoints = 0;
  let earnedPoints = 0;
  let needsManual = false;

  for (const q of questions) {
    const pts = Number(q.points ?? 0);
    totalPoints += pts;
    const awarded = answerMap.get(q.id);
    if (awarded === null || awarded === undefined) {
      if (q.question_type === 'essay' || !q.auto_grade) {
        needsManual = true;
      }
    } else {
      earnedPoints += Number(awarded);
    }
  }

  const percentage = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 10000) / 100 : 0;
  const passed = needsManual ? null : percentage >= passPercent ? 1 : 0;
  const nextStatus =
    markGradedIfDone && !needsManual && attempt.status !== 'in_progress'
      ? 'graded'
      : attempt.status;
  const gradedAt = nextStatus === 'graded' ? nowIso() : null;

  await env.DB.prepare(
    `UPDATE attempts
     SET score_earned = ?, score_total = ?, percentage = ?, passed = ?, needs_manual_grading = ?, status = ?, graded_at = COALESCE(?, graded_at)
     WHERE id = ?`
  )
    .bind(earnedPoints, totalPoints, percentage, passed, needsManual ? 1 : 0, nextStatus, gradedAt, attemptId)
    .run();
}

async function finalizeAndGradeAttempt(env: BoundEnv, attemptId: string, status: 'submitted' | 'expired'): Promise<void> {
  const attempt = await env.DB.prepare(
    `SELECT a.id, a.exam_id, a.status, e.pass_percent
     FROM attempts a INNER JOIN exams e ON e.id = a.exam_id
     WHERE a.id = ?`
  )
    .bind(attemptId)
    .first<{ id: string; exam_id: string; status: string; pass_percent: number }>();

  if (!attempt || attempt.status !== 'in_progress') return;

  const { results: questions } = await env.DB.prepare(
    `SELECT id, question_type, correct_answer, points, auto_grade FROM questions WHERE exam_id = ?`
  )
    .bind(attempt.exam_id)
    .all<{ id: string; question_type: string; correct_answer: string; points: number; auto_grade: number }>();

  const { results: existingAnswers } = await env.DB.prepare(
    `SELECT id, question_id, answer_value FROM attempt_answers WHERE attempt_id = ?`
  )
    .bind(attemptId)
    .all<{ id: string; question_id: string; answer_value: string }>();

  const ansMap = new Map<string, { id: string; answer_value: string }>();
  for (const row of existingAnswers) ansMap.set(row.question_id, row);

  const stamp = nowIso();
  for (const q of questions) {
    const existing = ansMap.get(q.id);
    const answerValue = existing?.answer_value ?? '';
    const isAutoGradable = q.question_type !== 'essay' && Boolean(q.auto_grade);

    let isCorrect: number | null = null;
    let pointsAwarded: number | null = null;

    if (isAutoGradable) {
      if (!answerValue.trim()) {
        isCorrect = 0;
        pointsAwarded = 0;
      } else if (q.question_type === 'mcq' || q.question_type === 'true_false') {
        const match = answerValue.trim() === String(q.correct_answer ?? '').trim();
        isCorrect = match ? 1 : 0;
        pointsAwarded = match ? Number(q.points) : 0;
      } else if (q.question_type === 'short_answer') {
        const accepted = String(q.correct_answer ?? '')
          .split('|')
          .map((s) => normalizeTextForComparison(s))
          .filter(Boolean);
        const normalizedAns = normalizeTextForComparison(answerValue);
        if (accepted.length === 0) {
          isCorrect = null;
          pointsAwarded = null;
        } else {
          const match = accepted.includes(normalizedAns);
          isCorrect = match ? 1 : 0;
          pointsAwarded = match ? Number(q.points) : 0;
        }
      }
    }

    if (existing) {
      await env.DB.prepare(
        `UPDATE attempt_answers SET is_correct = ?, points_awarded = ?, updated_at = ? WHERE id = ?`
      )
        .bind(isCorrect, pointsAwarded, stamp, existing.id)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO attempt_answers (id, attempt_id, question_id, answer_value, is_correct, points_awarded, updated_at)
         VALUES (?, ?, ?, '', ?, ?, ?)`
      )
        .bind(generateId('ans'), attemptId, q.id, isCorrect, pointsAwarded, stamp)
        .run();
    }
  }

  await env.DB.prepare(`UPDATE attempts SET status = ?, submitted_at = ? WHERE id = ?`)
    .bind(status, stamp, attemptId)
    .run();

  await recomputeAttemptTotals(env, attemptId, Number(attempt.pass_percent), true);
}

async function expireStaleAttemptsForStudent(env: BoundEnv, studentId: string): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT id, expires_at FROM attempts WHERE student_id = ? AND status = 'in_progress'`
  )
    .bind(studentId)
    .all<{ id: string; expires_at: string }>();
  const now = Date.now();
  for (const row of results) {
    if (Date.parse(row.expires_at) <= now) {
      await finalizeAndGradeAttempt(env, row.id, 'expired');
    }
  }
}

async function expireStaleAttemptsForExam(env: BoundEnv, examId: string): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT id, expires_at FROM attempts WHERE exam_id = ? AND status = 'in_progress'`
  )
    .bind(examId)
    .all<{ id: string; expires_at: string }>();
  const now = Date.now();
  for (const row of results) {
    if (Date.parse(row.expires_at) <= now) {
      await finalizeAndGradeAttempt(env, row.id, 'expired');
    }
  }
}

function verifyFileMagicBytes(bytes: Uint8Array, mimeType: string): boolean {
  if (bytes.length < 4) return false;
  if (mimeType === 'image/png') {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (mimeType === 'image/jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/gif') {
    return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38;
  }
  if (mimeType === 'image/webp') {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    );
  }
  if (mimeType === 'application/pdf') {
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
  }
  return false;
}

async function getExtraAttemptsForStudent(env: BoundEnv, examId: string, studentId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT extra_attempts FROM student_extra_attempts WHERE exam_id = ? AND student_id = ?`
  )
    .bind(examId, studentId)
    .first<{ extra_attempts: number }>();
  return Number(row?.extra_attempts ?? 0);
}

async function addExtraAttemptsForStudent(
  env: BoundEnv,
  examId: string,
  studentId: string,
  count: number
): Promise<void> {
  const stamp = nowIso();
  const existing = await env.DB.prepare(
    `SELECT id, extra_attempts FROM student_extra_attempts WHERE exam_id = ? AND student_id = ?`
  )
    .bind(examId, studentId)
    .first<{ id: string; extra_attempts: number }>();
  if (existing) {
    await env.DB.prepare(
      `UPDATE student_extra_attempts SET extra_attempts = ?, updated_at = ? WHERE id = ?`
    )
      .bind(Number(existing.extra_attempts ?? 0) + count, stamp, existing.id)
      .run();
  } else {
    await env.DB.prepare(
      `INSERT INTO student_extra_attempts (id, exam_id, student_id, extra_attempts, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind(generateId('exa'), examId, studentId, count, stamp)
      .run();
  }
}

async function loadAttemptDetail(
  env: BoundEnv,
  attemptId: string,
  requester: AuthUser
): Promise<AttemptDetail> {
  const row = await env.DB.prepare(
    `SELECT a.*, e.title AS exam_title, e.subject AS exam_subject,
            e.duration_minutes, e.pass_percent, e.allow_review, e.show_results_mode, e.closes_at,
            u.full_name AS student_name, u.identifier AS student_identifier,
            g.name_ar AS grade_name_ar
     FROM attempts a
     INNER JOIN exams e ON e.id = a.exam_id
     INNER JOIN users u ON u.id = a.student_id
     LEFT JOIN grades g ON g.id = u.grade_id
     WHERE a.id = ?`
  )
    .bind(attemptId)
    .first<Record<string, unknown>>();

  if (!row) throw new HttpError(404, 'المحاولة غير موجودة');
  if (requester.role === 'student' && String(row.student_id) !== requester.id) {
    throw new HttpError(403, 'لا تملك صلاحية عرض هذه المحاولة');
  }

  // Auto-expire if deadline passed
  if (String(row.status) === 'in_progress' && Date.parse(String(row.expires_at)) <= Date.now()) {
    await finalizeAndGradeAttempt(env, attemptId, 'expired');
    return loadAttemptDetail(env, attemptId, requester);
  }

  const isTeacher = requester.role === 'teacher';
  const status = String(row.status) as AttemptDetail['status'];
  const showMode = String(row.show_results_mode) as ShowResultsMode;
  const closesAt = row.closes_at ? String(row.closes_at) : null;

  let resultsVisible = true;
  if (!isTeacher) {
    if (status === 'in_progress') {
      resultsVisible = false;
    } else if (showMode === 'after_close' && closesAt && Date.parse(closesAt) > Date.now()) {
      resultsVisible = false;
    } else if (showMode === 'teacher_review' && status !== 'graded') {
      resultsVisible = false;
    }
  }

  const canSeeCorrectAnswers = isTeacher || (resultsVisible && Boolean(row.allow_review));

  const { results: qRows } = await env.DB.prepare(
    `SELECT * FROM questions WHERE exam_id = ? ORDER BY order_index, created_at`
  )
    .bind(String(row.exam_id))
    .all<Record<string, unknown>>();

  const { results: ansRows } = await env.DB.prepare(
    `SELECT question_id, answer_value, is_correct, points_awarded, teacher_comment
     FROM attempt_answers WHERE attempt_id = ?`
  )
    .bind(attemptId)
    .all<Record<string, unknown>>();

  const ansMap = new Map<string, Record<string, unknown>>();
  for (const a of ansRows) ansMap.set(String(a.question_id), a);

  let qOrder: string[] = [];
  let optOrders: Record<string, string[]> = {};
  try {
    qOrder = JSON.parse(String(row.question_order_json ?? '[]'));
    optOrders = JSON.parse(String(row.option_orders_json ?? '{}'));
  } catch {
    qOrder = [];
    optOrders = {};
  }

  const mappedQuestions = qRows.map((qr) => {
    const q = mapQuestionRow(qr, canSeeCorrectAnswers);
    const customOptOrder = optOrders[q.id];
    if (Array.isArray(customOptOrder) && customOptOrder.length === q.options.length) {
      const byId = new Map(q.options.map((o) => [o.id, o]));
      q.options = customOptOrder.map((id) => byId.get(id)).filter(Boolean) as QuestionOption[];
    }
    const rawAns = ansMap.get(q.id);
    const answer = rawAns
      ? {
          question_id: q.id,
          answer_value: String(rawAns.answer_value ?? ''),
          is_correct:
            canSeeCorrectAnswers && rawAns.is_correct !== null && rawAns.is_correct !== undefined
              ? Boolean(rawAns.is_correct)
              : null,
          points_awarded:
            resultsVisible && rawAns.points_awarded !== null && rawAns.points_awarded !== undefined
              ? Number(rawAns.points_awarded)
              : null,
          teacher_comment: resultsVisible ? String(rawAns.teacher_comment ?? '') : '',
        }
      : null;
    return { ...q, answer };
  });

  if (qOrder.length > 0) {
    const rank = new Map(qOrder.map((id, idx) => [id, idx]));
    mappedQuestions.sort((a, b) => (rank.get(a.id) ?? 9999) - (rank.get(b.id) ?? 9999));
  }

  return {
    id: String(row.id),
    exam_id: String(row.exam_id),
    exam_title: String(row.exam_title),
    exam_subject: String(row.exam_subject),
    duration_minutes: Number(row.duration_minutes),
    pass_percent: Number(row.pass_percent),
    allow_review: Boolean(row.allow_review),
    show_results_mode: showMode,
    student_id: String(row.student_id),
    student_name: String(row.student_name),
    student_identifier: String(row.student_identifier),
    grade_name_ar: row.grade_name_ar ? String(row.grade_name_ar) : null,
    attempt_number: Number(row.attempt_number),
    status,
    started_at: String(row.started_at),
    expires_at: String(row.expires_at),
    submitted_at: row.submitted_at ? String(row.submitted_at) : null,
    graded_at: row.graded_at ? String(row.graded_at) : null,
    score_earned: resultsVisible ? Number(row.score_earned ?? 0) : 0,
    score_total: Number(row.score_total ?? 0),
    percentage: resultsVisible ? Number(row.percentage ?? 0) : 0,
    passed: resultsVisible && row.passed !== null && row.passed !== undefined ? Boolean(row.passed) : null,
    needs_manual_grading: Boolean(row.needs_manual_grading),
    teacher_feedback: resultsVisible ? String(row.teacher_feedback ?? '') : '',
    results_visible: resultsVisible,
    questions: mappedQuestions,
  };
}

function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const pParts = pattern.split('/').filter(Boolean);
  const uParts = pathname.split('/').filter(Boolean);
  if (pParts.length !== uParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pParts.length; i++) {
    if (pParts[i].startsWith(':')) {
      params[pParts[i].slice(1)] = decodeURIComponent(uParts[i]);
    } else if (pParts[i] !== uParts[i]) {
      return null;
    }
  }
  return params;
}

export async function handleApiRequest(req: Request, rawEnv: GendyRuntimeEnv): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();

  try {
    // 1. Health & Public Metadata
    if (method === 'GET' && path === '/api/health') {
      return json({
        ok: true,
        service: 'gendy-platform',
        bindings: { db: Boolean(rawEnv.DB), media: Boolean(rawEnv.MEDIA) },
        media_mode: rawEnv.MEDIA ? 'r2' : 'd1',
        timestamp: nowIso(),
      });
    }

    if (!rawEnv.DB) {
      throw new HttpError(503, 'لم يتم ربط قاعدة بيانات D1 بالاسم (DB) في إعدادات Cloudflare Pages بعد.');
    }

    const env: BoundEnv = { ...rawEnv, DB: rawEnv.DB };

    if (method === 'GET' && path === '/api/grades') {
      const { results } = await env.DB.prepare(`SELECT * FROM grades ORDER BY level_order`).all<GradeItem>();
      return json({ grades: results });
    }

    if (method === 'GET' && path === '/api/bootstrap-status') {
      const teacher = await env.DB.prepare(`SELECT id FROM users WHERE role = 'teacher' LIMIT 1`).first<{ id: string }>();
      let hasBound = false;
      let boundLabel: string | null = null;
      if (teacher) {
        const cred = await env.DB.prepare(
          `SELECT device_label FROM webauthn_credentials WHERE user_id = ? AND is_primary_bound = 1 LIMIT 1`
        )
          .bind(teacher.id)
          .first<{ device_label: string }>();
        hasBound = Boolean(cred);
        boundLabel = cred?.device_label ?? null;
      }
      const { results: grades } = await env.DB.prepare(`SELECT * FROM grades ORDER BY level_order`).all<GradeItem>();
      let rpId = '';
      let rpName = env.WEBAUTHN_RP_NAME?.trim() || 'Al-Jundi';
      try {
        const rp = getOriginInfo(req, env);
        rpId = rp.rpId;
        rpName = rp.rpName;
      } catch {
        // Leave rpId empty on non-HTTPS non-loopback checks; WebAuthn endpoints still enforce strict validation.
      }
      return json({
        teacher_exists: Boolean(teacher),
        setup_code_required: Boolean(env.TEACHER_SETUP_CODE && env.TEACHER_SETUP_CODE.trim().length > 0),
        has_bound_biometric: hasBound,
        bound_device_label: boundLabel,
        rp_id: rpId,
        rp_name: rpName,
        grades,
      });
    }

    // 2. First-Run Teacher Setup (Zero hardcoded credentials)
    if (method === 'POST' && path === '/api/auth/teacher/setup') {
      const existingTeacher = await env.DB.prepare(`SELECT id FROM users WHERE role = 'teacher' LIMIT 1`).first();
      if (existingTeacher) {
        throw new HttpError(409, 'تم إنشاء حساب المعلم مسبقًا — الإعداد الأولي مغلق');
      }
      const body = await readJson(req);
      const expectedCode = env.TEACHER_SETUP_CODE?.trim();
      if (expectedCode) {
        const suppliedCode = String(body.setup_code ?? '').trim();
        if (!suppliedCode || !constantTimeEqualString(suppliedCode, expectedCode)) {
          throw new HttpError(403, 'كود إعداد المعلم غير صحيح');
        }
      }
      const fullName = cleanString(body.full_name, 120);
      const identifier = normalizeIdentifier(body.identifier || body.email);
      const email = cleanString(body.email || '', 160) || null;
      const phone = cleanString(body.phone || '', 40) || null;
      const password = requirePasswordStrength(body.password);

      if (fullName.length < 3) throw new HttpError(400, 'يرجى إدخال الاسم الكامل للمعلم');
      if (identifier.length < 3) throw new HttpError(400, 'يرجى إدخال بريد إلكتروني أو اسم مستخدم صالح');

      const passwordHash = await hashPassword(password);
      const userId = generateId('tch');
      const stamp = nowIso();
      await env.DB.prepare(
        `INSERT INTO users (id, full_name, identifier, email, phone, role, status, password_hash, created_at, updated_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, 'teacher', 'active', ?, ?, ?, ?)`
      )
        .bind(userId, fullName, identifier, email, phone, passwordHash, stamp, stamp, stamp)
        .run();

      const session = await createSession(env, userId, req);
      await logAudit(env, userId, 'teacher', 'teacher_setup', 'تم إنشاء حساب المعلم الأول وتفعيل المنصة');

      const user = await env.DB.prepare(
        `SELECT id, full_name, identifier, email, phone, role, status, grade_id, teacher_notes, created_at, last_login_at FROM users WHERE id = ?`
      )
        .bind(userId)
        .first<AuthUser>();

      return json(
        {
          token: session.token,
          expires_at: session.expires_at,
          user: await enrichUserProfile(env, { ...user!, grade_name_ar: null, track_ar: null, stage_ar: null, session_id: '' }),
        },
        201
      );
    }

    // 3. Student Registration
    if (method === 'POST' && path === '/api/auth/student/register') {
      const body = await readJson(req);
      const fullName = cleanString(body.full_name, 120);
      const identifier = normalizeIdentifier(body.identifier || body.phone || body.email);
      const email = cleanString(body.email || '', 160) || null;
      const phone = cleanString(body.phone || '', 40) || null;
      const gradeId = cleanString(body.grade_id, 60);
      const password = requirePasswordStrength(body.password);

      if (fullName.length < 3) throw new HttpError(400, 'يرجى إدخال اسم الطالب الكامل');
      if (identifier.length < 3) throw new HttpError(400, 'يرجى إدخال رقم الهاتف أو اسم مستخدم صالح');

      const grade = await env.DB.prepare(`SELECT id, name_ar, track_ar, stage_ar FROM grades WHERE id = ?`)
        .bind(gradeId)
        .first<GradeItem>();
      if (!grade) throw new HttpError(400, 'يرجى اختيار صف دراسي صحيح من القائمة');

      const exists = await env.DB.prepare(`SELECT id FROM users WHERE identifier = ?`).bind(identifier).first();
      if (exists) throw new HttpError(409, 'اسم المستخدم أو رقم الهاتف مسجل مسبقًا');

      const passwordHash = await hashPassword(password);
      const userId = generateId('std');
      const stamp = nowIso();
      await env.DB.prepare(
        `INSERT INTO users (id, full_name, identifier, email, phone, role, status, password_hash, grade_id, created_at, updated_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, 'student', 'active', ?, ?, ?, ?, ?)`
      )
        .bind(userId, fullName, identifier, email, phone, passwordHash, gradeId, stamp, stamp, stamp)
        .run();

      const session = await createSession(env, userId, req);
      await logAudit(env, userId, 'student', 'student_register', `تسجيل طالب جديد: ${fullName} (${grade.name_ar})`);

      return json(
        {
          token: session.token,
          expires_at: session.expires_at,
          user: {
            id: userId,
            full_name: fullName,
            identifier,
            email,
            phone,
            role: 'student',
            status: 'active',
            grade_id: grade.id,
            grade_name_ar: grade.name_ar,
            track_ar: grade.track_ar,
            stage_ar: grade.stage_ar,
            created_at: stamp,
            last_login_at: stamp,
          },
        },
        201
      );
    }

    // 4. Login / Logout / Me
    if (method === 'POST' && path === '/api/auth/login') {
      const body = await readJson(req);
      const identifier = normalizeIdentifier(body.identifier);
      const password = String(body.password ?? '');
      if (!identifier || !password) throw new HttpError(400, 'يرجى إدخال اسم المستخدم وكلمة المرور');

      const row = await env.DB.prepare(
        `SELECT u.*, g.name_ar AS grade_name_ar, g.track_ar, g.stage_ar
         FROM users u LEFT JOIN grades g ON g.id = u.grade_id
         WHERE u.identifier = ? OR lower(COALESCE(u.email, '')) = ?`
      )
        .bind(identifier, identifier)
        .first<AuthUser & { password_hash: string }>();

      if (!row || !(await verifyPassword(password, row.password_hash))) {
        throw new HttpError(401, 'بيانات الدخول غير صحيحة');
      }
      if (row.status === 'suspended') {
        throw new HttpError(403, 'تم تعليق هذا الحساب — يرجى التواصل مع المعلم');
      }

      const stamp = nowIso();
      await env.DB.prepare(`UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?`)
        .bind(stamp, stamp, row.id)
        .run();

      const session = await createSession(env, row.id, req);
      await logAudit(env, row.id, row.role, 'login', `تسجيل دخول: ${row.full_name}`);

      return json({
        token: session.token,
        expires_at: session.expires_at,
        user: await enrichUserProfile(env, { ...row, last_login_at: stamp, session_id: '' }),
      });
    }

    if (method === 'POST' && path === '/api/auth/logout') {
      const token = extractBearerToken(req);
      if (token) {
        const tokenHash = await sha256Base64Url(token);
        const stamp = nowIso();
        await env.DB.prepare(
          `UPDATE sessions SET logout_at = ?, last_seen_at = ?, revoked_at = COALESCE(revoked_at, ?) WHERE token_hash = ?`
        )
          .bind(stamp, stamp, stamp, tokenHash)
          .run();
      }
      return json({ ok: true });
    }

    if (method === 'POST' && path === '/api/auth/ping') {
      await requireAuth(req, env);
      return json({ ok: true, server_time: nowIso() });
    }

    if (method === 'GET' && path === '/api/auth/me') {
      const user = await requireAuth(req, env);
      return json({ user: await enrichUserProfile(env, user) });
    }

    // 5. WebAuthn Teacher Biometric Registration (Locked to FIRST device!)
    if (method === 'POST' && path === '/api/webauthn/register/options') {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const deviceId = cleanString(body.device_id, 128);
      if (!deviceId || deviceId.length < 8) throw new HttpError(400, 'معرّف الجهاز غير صالح');

      const existing = await env.DB.prepare(
        `SELECT id, device_label FROM webauthn_credentials WHERE user_id = ? AND is_primary_bound = 1 LIMIT 1`
      )
        .bind(teacher.id)
        .first<{ id: string; device_label: string }>();

      if (existing) {
        throw new HttpError(
          409,
          `حساب المعلم مرتبط بالفعل بالجهاز الأساسي (${existing.device_label}). لا يمكن ربط جهاز آخر إلا بعد إلغاء الربط عبر التحقق من الجهاز الأول نفسه.`
        );
      }

      const rp = getOriginInfo(req, env);
      const challenge = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
      const stamp = nowIso();
      await env.DB.prepare(
        `INSERT INTO webauthn_challenges (id, challenge, purpose, action_scope, target_user_id, expected_device_id, created_at, expires_at)
         VALUES (?, ?, 'register', 'bind_primary_device', ?, ?, ?, ?)`
      )
        .bind(generateId('chl'), challenge, teacher.id, deviceId, stamp, futureIso(CHALLENGE_DURATION_MS))
        .run();

      const userHandle = bytesToBase64Url(utf8ToBytes(teacher.id));
      return json({
        publicKey: {
          challenge,
          rp: { name: rp.rpName, id: rp.rpId },
          user: {
            id: userHandle,
            name: teacher.identifier,
            displayName: teacher.full_name,
          },
          pubKeyCredParams: [
            { alg: -7, type: 'public-key' },
            { alg: -257, type: 'public-key' },
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            residentKey: 'preferred',
            userVerification: 'required',
          },
          timeout: 60000,
          attestation: 'none',
        },
      });
    }

    if (method === 'POST' && path === '/api/webauthn/register/verify') {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const deviceId = cleanString(body.device_id, 128);
      const deviceLabel = cleanString(body.device_label || 'جهاز المعلم الأساسي', 100);
      const challengeValue = cleanString(body.challenge, 200);
      const attestationObject = String(body.attestationObject ?? '');
      const clientDataJSON = String(body.clientDataJSON ?? '');
      const transports = Array.isArray(body.transports) ? body.transports.slice(0, 10) : [];

      if (!deviceId || !challengeValue || !attestationObject || !clientDataJSON) {
        throw new HttpError(400, 'بيانات تسجيل البصمة غير مكتملة');
      }

      const chl = await env.DB.prepare(
        `SELECT id, expires_at, used_at, expected_device_id FROM webauthn_challenges
         WHERE challenge = ? AND purpose = 'register' AND target_user_id = ?`
      )
        .bind(challengeValue, teacher.id)
        .first<{ id: string; expires_at: string; used_at: string | null; expected_device_id: string }>();

      if (!chl || chl.used_at || Date.parse(chl.expires_at) <= Date.now()) {
        throw new HttpError(400, 'تحدي التسجيل منتهي الصلاحية أو غير صالح');
      }
      if (chl.expected_device_id !== deviceId) {
        throw new HttpError(403, 'تعارض في معرّف الجهاز أثناء التسجيل');
      }

      const rp = getOriginInfo(req, env);
      const verified = await verifyRegistrationResponse({
        attestationObjectB64Url: attestationObject,
        clientDataJSONB64Url: clientDataJSON,
        expectedChallenge: challengeValue,
        expectedOrigins: rp.origins,
        expectedRpId: rp.rpId,
      });

      const stamp = nowIso();
      await env.DB.prepare(`UPDATE webauthn_challenges SET used_at = ? WHERE id = ?`).bind(stamp, chl.id).run();

      await env.DB.prepare(
        `INSERT INTO webauthn_credentials (
           id, user_id, credential_id, public_key_cbor, algorithm, sign_count,
           transports_json, aaguid, device_id, device_label, device_user_agent, is_primary_bound, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
        .bind(
          generateId('wa'),
          teacher.id,
          verified.credentialId,
          verified.publicKeyCborBase64Url,
          verified.algorithm,
          verified.signCount,
          JSON.stringify(transports),
          verified.aaguid,
          deviceId,
          deviceLabel,
          cleanString(req.headers.get('user-agent') || '', 250),
          stamp
        )
        .run();

      await logAudit(
        env,
        teacher.id,
        'teacher',
        'webauthn_bound',
        `تم ربط بصمة الوجه/الجهاز الأساسي للمعلم: ${deviceLabel}`,
        { device_label: deviceLabel }
      );

      return json({
        ok: true,
        device_label: deviceLabel,
        created_at: stamp,
      });
    }

    // 6. WebAuthn Assertion (Required for Password Change / Recovery / Student Password Reset / Device Rotation)
    if (method === 'POST' && path === '/api/webauthn/assert/options') {
      const body = await readJson(req);
      const actionScope = cleanString(body.action_scope, 60);
      const deviceId = cleanString(body.device_id, 128);
      const allowedScopes = new Set([
        'change_teacher_password',
        'reset_student_password',
        'recover_teacher_password',
        'unbind_device',
      ]);
      if (!allowedScopes.has(actionScope)) {
        throw new HttpError(400, 'نطاق التحقق البيومتري غير صالح');
      }

      let targetTeacherId: string;
      if (actionScope === 'recover_teacher_password') {
        const identifier = normalizeIdentifier(body.identifier);
        const teacherRow = await env.DB.prepare(
          `SELECT id FROM users WHERE role = 'teacher' AND (identifier = ? OR lower(COALESCE(email, '')) = ?) LIMIT 1`
        )
          .bind(identifier, identifier)
          .first<{ id: string }>();
        if (!teacherRow) {
          throw new HttpError(404, 'لم يتم العثور على حساب المعلم بهذا المعرّف');
        }
        targetTeacherId = teacherRow.id;
      } else {
        const teacher = await requireTeacher(req, env);
        targetTeacherId = teacher.id;
      }

      const cred = await env.DB.prepare(
        `SELECT credential_id, device_id, device_label, transports_json
         FROM webauthn_credentials WHERE user_id = ? AND is_primary_bound = 1 LIMIT 1`
      )
        .bind(targetTeacherId)
        .first<{ credential_id: string; device_id: string; device_label: string; transports_json: string }>();

      if (!cred) {
        throw new HttpError(
          403,
          'لم يتم ربط بصمة وجه المعلم بعد. يجب ربط الجهاز الأساسي من صفحة الأمان أولًا قبل تنفيذ هذا الإجراء.'
        );
      }

      if (!deviceId || cred.device_id !== deviceId) {
        throw new HttpError(
          403,
          `هذا الجهاز غير مطابق للجهاز الأساسي المرتبط بحساب المعلم (${cred.device_label}). يجب استخدام الجهاز المسجّل أول مرة.`
        );
      }

      let transports: string[] = [];
      try {
        transports = JSON.parse(cred.transports_json || '[]');
      } catch {
        transports = [];
      }

      const rp = getOriginInfo(req, env);
      const challenge = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
      await env.DB.prepare(
        `INSERT INTO webauthn_challenges (id, challenge, purpose, action_scope, target_user_id, expected_device_id, created_at, expires_at)
         VALUES (?, ?, 'assert', ?, ?, ?, ?, ?)`
      )
        .bind(generateId('chl'), challenge, actionScope, targetTeacherId, cred.device_id, nowIso(), futureIso(CHALLENGE_DURATION_MS))
        .run();

      return json({
        publicKey: {
          challenge,
          rpId: rp.rpId,
          timeout: 60000,
          userVerification: 'required',
          allowCredentials: [
            {
              id: cred.credential_id,
              type: 'public-key',
              transports,
            },
          ],
        },
        bound_device_label: cred.device_label,
      });
    }

    if (method === 'POST' && path === '/api/webauthn/assert/verify') {
      const body = await readJson(req);
      const challengeValue = cleanString(body.challenge, 200);
      const credentialId = cleanString(body.credentialId, 400);
      const authenticatorData = String(body.authenticatorData ?? '');
      const clientDataJSON = String(body.clientDataJSON ?? '');
      const signature = String(body.signature ?? '');
      const deviceId = cleanString(body.device_id, 128);

      if (!challengeValue || !credentialId || !authenticatorData || !clientDataJSON || !signature) {
        throw new HttpError(400, 'بيانات التحقق البيومتري غير مكتملة');
      }

      const chl = await env.DB.prepare(
        `SELECT id, action_scope, target_user_id, expected_device_id, expires_at, used_at
         FROM webauthn_challenges
         WHERE challenge = ? AND purpose = 'assert'`
      )
        .bind(challengeValue)
        .first<{
          id: string;
          action_scope: string;
          target_user_id: string;
          expected_device_id: string;
          expires_at: string;
          used_at: string | null;
        }>();

      if (!chl || chl.used_at || Date.parse(chl.expires_at) <= Date.now()) {
        throw new HttpError(400, 'تحدي التحقق منتهي الصلاحية أو غير صالح');
      }

      if (!deviceId || chl.expected_device_id !== deviceId) {
        throw new HttpError(403, 'هذا الجهاز ليس الجهاز الأساسي المرتبط بحساب المعلم');
      }

      const cred = await env.DB.prepare(
        `SELECT id, user_id, credential_id, public_key_cbor, sign_count, device_id
         FROM webauthn_credentials
         WHERE credential_id = ? AND user_id = ? AND is_primary_bound = 1`
      )
        .bind(credentialId, chl.target_user_id)
        .first<{
          id: string;
          user_id: string;
          credential_id: string;
          public_key_cbor: string;
          sign_count: number;
          device_id: string;
        }>();

      if (!cred) {
        throw new HttpError(403, 'مفتاح البصمة لا يطابق الجهاز المرتبط بحساب المعلم');
      }

      const rp = getOriginInfo(req, env);
      const { newSignCount } = await verifyAssertionResponse({
        authenticatorDataB64Url: authenticatorData,
        clientDataJSONB64Url: clientDataJSON,
        signatureB64Url: signature,
        expectedChallenge: challengeValue,
        expectedOrigins: rp.origins,
        expectedRpId: rp.rpId,
        storedPublicKeyCborB64Url: cred.public_key_cbor,
        previousSignCount: Number(cred.sign_count ?? 0),
      });

      const stamp = nowIso();
      await env.DB.prepare(`UPDATE webauthn_challenges SET used_at = ? WHERE id = ?`).bind(stamp, chl.id).run();
      await env.DB.prepare(`UPDATE webauthn_credentials SET sign_count = ?, last_used_at = ? WHERE id = ?`)
        .bind(newSignCount, stamp, cred.id)
        .run();

      const rawToken = randomToken(32);
      const tokenHash = await sha256Base64Url(rawToken);
      const expiresAt = futureIso(VERIFICATION_DURATION_MS);

      await env.DB.prepare(
        `INSERT INTO biometric_verifications (id, token_hash, teacher_id, credential_id, action_scope, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(generateId('bv'), tokenHash, cred.user_id, cred.credential_id, chl.action_scope, stamp, expiresAt)
        .run();

      return json({
        verification_token: rawToken,
        action_scope: chl.action_scope,
        expires_at: expiresAt,
      });
    }

    // Unbind bound device ONLY after verifying from the bound device itself
    if (method === 'POST' && path === '/api/webauthn/unbind') {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      await consumeBiometricVerificationToken(env, body.verification_token, ['unbind_device'], teacher.id);
      await env.DB.prepare(`DELETE FROM webauthn_credentials WHERE user_id = ?`).bind(teacher.id).run();
      await logAudit(env, teacher.id, 'teacher', 'webauthn_unbound', 'تم إلغاء ربط الجهاز الأساسي للمعلم بعد التحقق البيومتري');
      return json({ ok: true });
    }

    // 7. Teacher Password Recovery & Change (STRICTLY gated by WebAuthn!)
    if (method === 'POST' && path === '/api/auth/teacher/recover') {
      const body = await readJson(req);
      const newPassword = requirePasswordStrength(body.new_password);
      const proof = await consumeBiometricVerificationToken(env, body.verification_token, ['recover_teacher_password']);

      const newHash = await hashPassword(newPassword);
      const stamp = nowIso();
      await env.DB.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ? AND role = 'teacher'`)
        .bind(newHash, stamp, proof.teacher_id)
        .run();
      // Revoke old sessions for security
      await env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ?`).bind(stamp, proof.teacher_id).run();

      await logAudit(env, proof.teacher_id, 'teacher', 'teacher_password_recovered', 'تمت استعادة كلمة مرور المعلم بعد التحقق من بصمة الجهاز المرتبط');
      return json({ ok: true, message: 'تم تحديث كلمة المرور بنجاح بعد التحقق البيومتري' });
    }

    if (method === 'POST' && path === '/api/auth/teacher/change-password') {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const newPassword = requirePasswordStrength(body.new_password);
      await consumeBiometricVerificationToken(env, body.verification_token, ['change_teacher_password'], teacher.id);

      const newHash = await hashPassword(newPassword);
      const stamp = nowIso();
      await env.DB.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`)
        .bind(newHash, stamp, teacher.id)
        .run();
      // Revoke other sessions
      await env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ?`)
        .bind(stamp, teacher.id, teacher.session_id)
        .run();

      await logAudit(env, teacher.id, 'teacher', 'teacher_password_changed', 'تم تغيير كلمة مرور المعلم بعد التحقق من بصمة الجهاز المرتبط');
      return json({ ok: true });
    }

    // 8. Student Password Reset Request (Does NOT allow self-reset!)
    if (method === 'POST' && path === '/api/password-requests') {
      const body = await readJson(req);
      const identifier = normalizeIdentifier(body.identifier);
      const reason = cleanString(body.reason || '', 300);
      if (!identifier) throw new HttpError(400, 'يرجى إدخال اسم المستخدم أو رقم الهاتف');

      const student = await env.DB.prepare(
        `SELECT id, full_name FROM users WHERE role = 'student' AND (identifier = ? OR lower(COALESCE(email, '')) = ?) LIMIT 1`
      )
        .bind(identifier, identifier)
        .first<{ id: string; full_name: string }>();

      // Avoid leaking existence on unknown identifier
      if (student) {
        const pending = await env.DB.prepare(
          `SELECT id FROM password_reset_requests WHERE student_id = ? AND status = 'pending' LIMIT 1`
        )
          .bind(student.id)
          .first();
        if (!pending) {
          await env.DB.prepare(
            `INSERT INTO password_reset_requests (id, student_id, reason, status, requested_at)
             VALUES (?, ?, ?, 'pending', ?)`
          )
            .bind(generateId('prq'), student.id, reason, nowIso())
            .run();
          await logAudit(env, student.id, 'student', 'password_reset_requested', `طلب إعادة تعيين كلمة مرور من الطالب: ${student.full_name}`);
        }
      }

      return json({
        ok: true,
        message: 'تم إرسال طلبك إلى المعلم. لا يتم تغيير كلمة المرور إلا بعد موافقة المعلم والتحقق البيومتري من جهازه.',
      });
    }

    // 9. Teacher Media Upload & Safe Media Read (R2 / Local Adapter)
    if (method === 'POST' && path === '/api/teacher/media/upload') {
      const teacher = await requireTeacher(req, env);
      const contentType = req.headers.get('content-type') || '';
      if (!contentType.includes('multipart/form-data')) {
        throw new HttpError(400, 'يجب رفع الملف باستخدام multipart/form-data');
      }
      const form = await req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new HttpError(400, 'لم يتم إرفاق أي ملف');
      }
      if (!ALLOWED_UPLOAD_TYPES.has(file.type)) {
        throw new HttpError(400, 'نوع الملف غير مدعوم. المسموح: JPG, PNG, WEBP, GIF, PDF');
      }
      if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
        throw new HttpError(400, 'حجم الملف يجب ألا يتجاوز 5 ميجابايت');
      }

      const extMap: Record<string, string> = {
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
        'image/gif': 'gif',
        'application/pdf': 'pdf',
      };
      const MAX_D1_MEDIA_BYTES = 1024 * 1024; // 1 MB raw (~1.33 MB base64, safely under D1's 2 MB row limit)
      if (!env.MEDIA && file.size > MAX_D1_MEDIA_BYTES) {
        throw new HttpError(400, 'في الوضع المجاني بدون R2 يجب ألا يتجاوز حجم المرفق 1 ميجابايت — اضغط الصورة أو فعّل R2 لاحقًا للملفات حتى 5 ميجابايت.');
      }

      const ext = extMap[file.type] || 'bin';
      const objectKey = `${generateId('qimg')}.${ext}`;
      const bytes = await file.arrayBuffer();
      const uint8 = new Uint8Array(bytes);
      if (!verifyFileMagicBytes(uint8, file.type)) {
        throw new HttpError(400, 'محتوى الملف لا يطابق نوعه المصرّح به');
      }

      if (env.MEDIA) {
        await env.MEDIA.put(objectKey, bytes, file.type);
      } else {
        let binary = '';
        const chunkSize = 0x8000;
        for (let i = 0; i < uint8.length; i += chunkSize) {
          binary += String.fromCharCode(...uint8.subarray(i, i + chunkSize));
        }
        const dataBase64 = btoa(binary);
        await env.DB.prepare(
          `INSERT INTO media_blobs (object_key, mime_type, size_bytes, data_base64, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
          .bind(objectKey, file.type, file.size, dataBase64, nowIso())
          .run();
      }
      await env.DB.prepare(
        `INSERT INTO media_objects (object_key, original_name, mime_type, size_bytes, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
        .bind(objectKey, cleanString(file.name, 160), file.type, file.size, teacher.id, nowIso())
        .run();

      return json({
        object_key: objectKey,
        url: `/api/media/${encodeURIComponent(objectKey)}`,
        mime_type: file.type,
        size_bytes: file.size,
        storage: env.MEDIA ? 'r2' : 'd1',
      }, 201);
    }

    const mediaMatch = matchPath('/api/media/:key', path);
    if (method === 'GET' && mediaMatch) {
      const key = mediaMatch.key;
      if (!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(key)) {
        throw new HttpError(400, 'معرّف الملف غير صالح');
      }
      if (env.MEDIA) {
        const obj = await env.MEDIA.get(key);
        if (obj) {
          const data = await obj.arrayBuffer();
          return new Response(data, {
            status: 200,
            headers: {
              'Content-Type': obj.contentType || 'application/octet-stream',
              'Content-Length': String(obj.size),
              'Cache-Control': 'private, max-age=86400',
              'X-Content-Type-Options': 'nosniff',
              'Cross-Origin-Resource-Policy': 'same-origin',
            },
          });
        }
      }
      const blob = await env.DB.prepare(
        `SELECT mime_type, size_bytes, data_base64 FROM media_blobs WHERE object_key = ? LIMIT 1`
      )
        .bind(key)
        .first<{ mime_type: string; size_bytes: number; data_base64: string }>();
      if (!blob) throw new HttpError(404, 'الملف غير موجود');
      const binary = atob(blob.data_base64);
      const out = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
      }
      return new Response(out.buffer, {
        status: 200,
        headers: {
          'Content-Type': blob.mime_type || 'application/octet-stream',
          'Content-Length': String(out.byteLength),
          'Cache-Control': 'private, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
        },
      });
    }

    // 10. Teacher Overview & Audit Logs
    if (method === 'GET' && path === '/api/teacher/overview') {
      const teacher = await requireTeacher(req, env);
      const studentsAgg = await env.DB.prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_count,
           SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END) AS suspended_count
         FROM users WHERE role = 'student'`
      ).first<{ total: number; active_count: number; suspended_count: number }>();

      const examsAgg = await env.DB.prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS published_count
         FROM exams WHERE teacher_id = ?`
      )
        .bind(teacher.id)
        .first<{ total: number; published_count: number }>();

      const attemptsAgg = await env.DB.prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN a.needs_manual_grading = 1 AND a.status IN ('submitted', 'expired') THEN 1 ELSE 0 END) AS pending_grading
         FROM attempts a INNER JOIN exams e ON e.id = a.exam_id WHERE e.teacher_id = ?`
      )
        .bind(teacher.id)
        .first<{ total: number; pending_grading: number }>();

      const pwdPending = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM password_reset_requests WHERE status = 'pending'`
      ).first<{ cnt: number }>();

      const extraPending = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM extra_attempt_requests WHERE status = 'pending'`
      ).first<{ cnt: number }>();

      const cred = await env.DB.prepare(
        `SELECT device_label, created_at FROM webauthn_credentials WHERE user_id = ? AND is_primary_bound = 1 LIMIT 1`
      )
        .bind(teacher.id)
        .first<{ device_label: string; created_at: string }>();

      const { results: recentAttempts } = await env.DB.prepare(
        `SELECT a.id, e.title AS exam_title, u.full_name AS student_name, g.name_ar AS grade_name_ar,
                a.status, a.score_earned, a.score_total, a.percentage, a.needs_manual_grading, a.submitted_at, a.started_at
         FROM attempts a
         INNER JOIN exams e ON e.id = a.exam_id
         INNER JOIN users u ON u.id = a.student_id
         LEFT JOIN grades g ON g.id = u.grade_id
         WHERE e.teacher_id = ?
         ORDER BY COALESCE(a.submitted_at, a.started_at) DESC
         LIMIT 8`
      )
        .bind(teacher.id)
        .all<Record<string, unknown>>();

      const { results: gradeDistribution } = await env.DB.prepare(
        `SELECT g.id AS grade_id, g.name_ar AS grade_name_ar, g.track_ar, COUNT(u.id) AS student_count
         FROM grades g
         INNER JOIN users u ON u.grade_id = g.id AND u.role = 'student'
         GROUP BY g.id, g.name_ar, g.track_ar, g.level_order
         ORDER BY g.level_order`
      ).all<{ grade_id: string; grade_name_ar: string; track_ar: string; student_count: number }>();

      return json({
        students_total: Number(studentsAgg?.total ?? 0),
        students_active: Number(studentsAgg?.active_count ?? 0),
        students_suspended: Number(studentsAgg?.suspended_count ?? 0),
        exams_total: Number(examsAgg?.total ?? 0),
        exams_published: Number(examsAgg?.published_count ?? 0),
        attempts_total: Number(attemptsAgg?.total ?? 0),
        attempts_pending_grading: Number(attemptsAgg?.pending_grading ?? 0),
        password_requests_pending: Number(pwdPending?.cnt ?? 0),
        extra_attempt_requests_pending: Number(extraPending?.cnt ?? 0),
        has_bound_biometric: Boolean(cred),
        bound_device_label: cred?.device_label ?? null,
        bound_device_created_at: cred?.created_at ?? null,
        recent_attempts: recentAttempts.map((r) => ({
          ...r,
          needs_manual_grading: Boolean(r.needs_manual_grading),
          score_earned: Number(r.score_earned ?? 0),
          score_total: Number(r.score_total ?? 0),
          percentage: Number(r.percentage ?? 0),
        })),
        grade_distribution: gradeDistribution,
      });
    }

    if (method === 'GET' && path === '/api/teacher/audit-logs') {
      await requireTeacher(req, env);
      const { results } = await env.DB.prepare(
        `SELECT l.id, l.actor_id, u.full_name AS actor_name, l.actor_role, l.event_type, l.summary_ar, l.created_at
         FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
         ORDER BY l.created_at DESC LIMIT 60`
      ).all();
      return json({ logs: results });
    }

    // 11. Teacher Student Management & Password Resets
    if (method === 'GET' && path === '/api/teacher/students') {
      await requireTeacher(req, env);
      const gradeId = url.searchParams.get('grade_id') || '';
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();

      const where: string[] = [`u.role = 'student'`];
      const binds: unknown[] = [];
      if (gradeId) {
        where.push('u.grade_id = ?');
        binds.push(gradeId);
      }
      if (q) {
        where.push('(lower(u.full_name) LIKE ? OR lower(u.identifier) LIKE ? OR lower(COALESCE(u.phone, \'\')) LIKE ?)');
        const like = `%${q}%`;
        binds.push(like, like, like);
      }

      const { results } = await env.DB.prepare(
        `SELECT u.id, u.full_name, u.identifier, u.email, u.phone, u.role, u.status, u.grade_id,
                u.teacher_notes, u.created_at, u.last_login_at,
                g.name_ar AS grade_name_ar, g.track_ar, g.stage_ar,
                (SELECT COUNT(*) FROM attempts a WHERE a.student_id = u.id) AS attempts_count
         FROM users u
         LEFT JOIN grades g ON g.id = u.grade_id
         WHERE ${where.join(' AND ')}
         ORDER BY u.created_at DESC`
      )
        .bind(...binds)
        .all();

      return json({ students: results });
    }

    if (method === 'POST' && path === '/api/teacher/students') {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const fullName = cleanString(body.full_name, 120);
      const identifier = normalizeIdentifier(body.identifier);
      const password = requirePasswordStrength(body.password);
      const gradeId = cleanString(body.grade_id, 60);
      const phone = cleanString(body.phone || '', 40) || null;
      const email = cleanString(body.email || '', 120) || null;
      const teacherNotes = cleanString(body.teacher_notes || '', 500);

      if (fullName.length < 2) throw new HttpError(400, 'يرجى إدخال اسم الطالب كاملًا');
      if (identifier.length < 3) throw new HttpError(400, 'اسم المستخدم أو رقم الهاتف يجب أن يكون 3 أحرف على الأقل');

      const grade = await env.DB.prepare(`SELECT id, name_ar FROM grades WHERE id = ?`).bind(gradeId).first<{ id: string; name_ar: string }>();
      if (!grade) throw new HttpError(400, 'يرجى اختيار صف دراسي صحيح');

      const existing = await env.DB.prepare(`SELECT id FROM users WHERE identifier = ?`).bind(identifier).first();
      if (existing) throw new HttpError(409, 'اسم المستخدم أو رقم الهاتف مسجل مسبقًا');

      const studentId = generateId('stu');
      const stamp = nowIso();
      const hash = await hashPassword(password);
      await env.DB.prepare(
        `INSERT INTO users (id, full_name, identifier, email, phone, role, status, password_hash, grade_id, teacher_notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'student', 'active', ?, ?, ?, ?, ?)`
      )
        .bind(studentId, fullName, identifier, email, phone, hash, grade.id, teacherNotes, stamp, stamp)
        .run();

      await logAudit(
        env,
        teacher.id,
        'teacher',
        'student_created',
        `إنشاء حساب طالب جديد بواسطة المعلم: ${fullName} (${grade.name_ar})`,
        { student_id: studentId }
      );
      return json({ id: studentId, ok: true }, 201);
    }

    const stStatusMatch = matchPath('/api/teacher/students/:id/status', path);
    if (method === 'PATCH' && stStatusMatch) {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const status = String(body.status ?? '');
      if (!['active', 'suspended'].includes(status)) {
        throw new HttpError(400, 'حالة الطالب غير صالحة');
      }
      await env.DB.prepare(`UPDATE users SET status = ?, updated_at = ? WHERE id = ? AND role = 'student'`)
        .bind(status, nowIso(), stStatusMatch.id)
        .run();
      if (status === 'suspended') {
        await env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ?`).bind(nowIso(), stStatusMatch.id).run();
      }
      await logAudit(
        env,
        teacher.id,
        'teacher',
        'student_status_changed',
        status === 'suspended' ? 'تم تعليق حساب طالب' : 'تم إعادة تفعيل حساب طالب',
        { student_id: stStatusMatch.id }
      );
      return json({ ok: true });
    }

    const stGradeMatch = matchPath('/api/teacher/students/:id/grade', path);
    if (method === 'PATCH' && stGradeMatch) {
      await requireTeacher(req, env);
      const body = await readJson(req);
      const gradeId = cleanString(body.grade_id, 60);
      const grade = await env.DB.prepare(`SELECT id FROM grades WHERE id = ?`).bind(gradeId).first();
      if (!grade) throw new HttpError(400, 'الصف الدراسي غير صالح');
      await env.DB.prepare(`UPDATE users SET grade_id = ?, updated_at = ? WHERE id = ? AND role = 'student'`)
        .bind(gradeId, nowIso(), stGradeMatch.id)
        .run();
      return json({ ok: true });
    }

    const stResetPwdMatch = matchPath('/api/teacher/students/:id/reset-password', path);
    if (method === 'POST' && stResetPwdMatch) {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const newPassword = requirePasswordStrength(body.new_password);
      await consumeBiometricVerificationToken(env, body.verification_token, ['reset_student_password'], teacher.id);

      const student = await env.DB.prepare(`SELECT id, full_name FROM users WHERE id = ? AND role = 'student'`)
        .bind(stResetPwdMatch.id)
        .first<{ id: string; full_name: string }>();
      if (!student) throw new HttpError(404, 'الطالب غير موجود');

      const hash = await hashPassword(newPassword);
      const stamp = nowIso();
      await env.DB.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).bind(hash, stamp, student.id).run();
      await env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ?`).bind(stamp, student.id).run();

      await logAudit(
        env,
        teacher.id,
        'teacher',
        'student_password_reset',
        `تمت إعادة تعيين كلمة مرور الطالب (${student.full_name}) بعد التحقق البيومتري`
      );
      return json({ ok: true });
    }

    const stAttemptsMatch = matchPath('/api/teacher/students/:id/attempts', path);
    if (method === 'GET' && stAttemptsMatch) {
      await requireTeacher(req, env);
      const { results } = await env.DB.prepare(
        `SELECT a.id, a.exam_id, e.title AS exam_title, e.subject AS exam_subject,
                a.attempt_number, a.status, a.score_earned, a.score_total, a.percentage,
                a.passed, a.needs_manual_grading, a.started_at, a.submitted_at
         FROM attempts a INNER JOIN exams e ON e.id = a.exam_id
         WHERE a.student_id = ? ORDER BY a.started_at DESC`
      )
        .bind(stAttemptsMatch.id)
        .all();
      return json({ attempts: results });
    }

    if (method === 'GET' && path === '/api/teacher/password-requests') {
      await requireTeacher(req, env);
      const { results } = await env.DB.prepare(
        `SELECT r.id, r.student_id, u.full_name AS student_name, u.identifier AS student_identifier,
                g.name_ar AS grade_name_ar, r.reason, r.status, r.requested_at, r.resolved_at, r.resolution_note
         FROM password_reset_requests r
         INNER JOIN users u ON u.id = r.student_id
         LEFT JOIN grades g ON g.id = u.grade_id
         ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.requested_at DESC`
      ).all();
      return json({ requests: results });
    }

    const prqApproveMatch = matchPath('/api/teacher/password-requests/:id/approve', path);
    if (method === 'POST' && prqApproveMatch) {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const newPassword = requirePasswordStrength(body.new_password);
      const note = cleanString(body.note || '', 250);
      await consumeBiometricVerificationToken(env, body.verification_token, ['reset_student_password'], teacher.id);

      const prq = await env.DB.prepare(
        `SELECT r.id, r.student_id, r.status, u.full_name
         FROM password_reset_requests r INNER JOIN users u ON u.id = r.student_id
         WHERE r.id = ?`
      )
        .bind(prqApproveMatch.id)
        .first<{ id: string; student_id: string; status: string; full_name: string }>();

      if (!prq) throw new HttpError(404, 'الطلب غير موجود');
      if (prq.status !== 'pending') throw new HttpError(409, 'تم التعامل مع هذا الطلب مسبقًا');

      const stamp = nowIso();
      const hash = await hashPassword(newPassword);
      await env.DB.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).bind(hash, stamp, prq.student_id).run();
      await env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ?`).bind(stamp, prq.student_id).run();
      await env.DB.prepare(
        `UPDATE password_reset_requests SET status = 'approved', resolved_at = ?, resolved_by = ?, resolution_note = ? WHERE id = ?`
      )
        .bind(stamp, teacher.id, note, prq.id)
        .run();

      await logAudit(
        env,
        teacher.id,
        'teacher',
        'password_request_approved',
        `اعتماد طلب تغيير كلمة مرور الطالب (${prq.full_name}) بعد التحقق البيومتري`
      );
      return json({ ok: true });
    }

    const prqRejectMatch = matchPath('/api/teacher/password-requests/:id/reject', path);
    if (method === 'POST' && prqRejectMatch) {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const note = cleanString(body.note || '', 250);
      await env.DB.prepare(
        `UPDATE password_reset_requests SET status = 'rejected', resolved_at = ?, resolved_by = ?, resolution_note = ?
         WHERE id = ? AND status = 'pending'`
      )
        .bind(nowIso(), teacher.id, note, prqRejectMatch.id)
        .run();
      return json({ ok: true });
    }

    // 12. Teacher Exams & Question Builder
    if (method === 'GET' && path === '/api/teacher/exams') {
      const teacher = await requireTeacher(req, env);
      const { results } = await env.DB.prepare(
        `SELECT e.*,
                (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) AS question_count,
                (SELECT COALESCE(SUM(q.points), 0) FROM questions q WHERE q.exam_id = e.id) AS total_points,
                (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id) AS attempt_count,
                (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id AND a.needs_manual_grading = 1 AND a.status IN ('submitted','expired')) AS pending_grading_count
         FROM exams e
         WHERE e.teacher_id = ?
         ORDER BY e.updated_at DESC`
      )
        .bind(teacher.id)
        .all<Record<string, unknown>>();

      const gradesMap = await fetchExamGradesMap(
        env,
        results.map((r) => String(r.id))
      );

      const exams = results.map((r) => {
        const grades = gradesMap.get(String(r.id)) ?? [];
        return {
          ...r,
          shuffle_questions: Boolean(r.shuffle_questions),
          shuffle_options: Boolean(r.shuffle_options),
          allow_review: Boolean(r.allow_review),
          duration_minutes: Number(r.duration_minutes),
          pass_percent: Number(r.pass_percent),
          max_attempts: Number(r.max_attempts),
          question_count: Number(r.question_count ?? 0),
          total_points: Number(r.total_points ?? 0),
          attempt_count: Number(r.attempt_count ?? 0),
          pending_grading_count: Number(r.pending_grading_count ?? 0),
          grade_ids: grades.map((g) => g.id),
          grades,
        };
      });

      return json({ exams });
    }

    if (method === 'POST' && path === '/api/teacher/exams') {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const title = cleanString(body.title, 200);
      const description = cleanString(body.description || '', 1500);
      const subject = cleanString(body.subject, 120);
      const durationMinutes = Math.max(1, Math.min(480, Number(body.duration_minutes ?? 30)));
      const passPercent = Math.max(0, Math.min(100, Number(body.pass_percent ?? 50)));
      const maxAttempts = Math.max(1, Math.min(20, Number(body.max_attempts ?? 1)));
      const shuffleQuestions = body.shuffle_questions ? 1 : 0;
      const shuffleOptions = body.shuffle_options ? 1 : 0;
      const allowReview = body.allow_review === false ? 0 : 1;
      const showResultsMode: ShowResultsMode = ['immediate', 'after_close', 'teacher_review'].includes(String(body.show_results_mode))
        ? (String(body.show_results_mode) as ShowResultsMode)
        : 'immediate';
      const status: ExamStatus = ['draft', 'published', 'archived'].includes(String(body.status))
        ? (String(body.status) as ExamStatus)
        : 'draft';
      const examKind: ExamKind = body.exam_kind === 'homework' ? 'homework' : 'exam';
      const opensAt = body.opens_at ? String(body.opens_at) : null;
      const closesAt = body.closes_at ? String(body.closes_at) : null;
      const gradeIds = Array.isArray(body.grade_ids) ? body.grade_ids.map((g) => cleanString(g, 60)).filter(Boolean) : [];

      if (title.length < 3) throw new HttpError(400, 'يرجى إدخال عنوان الامتحان أو الواجب');
      if (!subject) throw new HttpError(400, 'يرجى تحديد المادة الدراسية');
      if (gradeIds.length === 0) throw new HttpError(400, 'يرجى اختيار صف دراسي واحد على الأقل');

      const examId = generateId('exm');
      const stamp = nowIso();
      await env.DB.prepare(
        `INSERT INTO exams (
           id, teacher_id, title, description, subject, exam_kind, duration_minutes, pass_percent, max_attempts,
           shuffle_questions, shuffle_options, show_results_mode, allow_review, status, opens_at, closes_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          examId,
          teacher.id,
          title,
          description,
          subject,
          examKind,
          durationMinutes,
          passPercent,
          maxAttempts,
          shuffleQuestions,
          shuffleOptions,
          showResultsMode,
          allowReview,
          status,
          opensAt,
          closesAt,
          stamp,
          stamp
        )
        .run();

      for (const gid of new Set(gradeIds)) {
        await env.DB.prepare(`INSERT OR IGNORE INTO exam_grades (exam_id, grade_id) VALUES (?, ?)`).bind(examId, gid).run();
      }

      await logAudit(
        env,
        teacher.id,
        'teacher',
        'exam_created',
        examKind === 'homework' ? `إنشاء واجب جديد: ${title}` : `إنشاء امتحان جديد: ${title}`
      );
      return json({ id: examId }, 201);
    }

    const examDetailMatch = matchPath('/api/teacher/exams/:id', path);
    if (examDetailMatch && method === 'GET') {
      const teacher = await requireTeacher(req, env);
      const exam = await env.DB.prepare(`SELECT * FROM exams WHERE id = ? AND teacher_id = ?`)
        .bind(examDetailMatch.id, teacher.id)
        .first<Record<string, unknown>>();
      if (!exam) throw new HttpError(404, 'الامتحان غير موجود');

      const gradesMap = await fetchExamGradesMap(env, [examDetailMatch.id]);
      const grades = gradesMap.get(examDetailMatch.id) ?? [];
      const { results: qRows } = await env.DB.prepare(
        `SELECT * FROM questions WHERE exam_id = ? ORDER BY order_index, created_at`
      )
        .bind(examDetailMatch.id)
        .all<Record<string, unknown>>();

      return json({
        exam: {
          ...exam,
          shuffle_questions: Boolean(exam.shuffle_questions),
          shuffle_options: Boolean(exam.shuffle_options),
          allow_review: Boolean(exam.allow_review),
          grade_ids: grades.map((g) => g.id),
          grades,
        },
        questions: qRows.map((qr) => mapQuestionRow(qr, true)),
      });
    }

    if (examDetailMatch && method === 'PATCH') {
      const teacher = await requireTeacher(req, env);
      const existing = await env.DB.prepare(`SELECT * FROM exams WHERE id = ? AND teacher_id = ?`)
        .bind(examDetailMatch.id, teacher.id)
        .first<Record<string, unknown>>();
      if (!existing) throw new HttpError(404, 'الامتحان غير موجود');

      const body = await readJson(req);
      const title = body.title !== undefined ? cleanString(body.title, 200) : String(existing.title);
      const description = body.description !== undefined ? cleanString(body.description, 1500) : String(existing.description ?? '');
      const subject = body.subject !== undefined ? cleanString(body.subject, 120) : String(existing.subject);
      const durationMinutes =
        body.duration_minutes !== undefined ? Math.max(1, Math.min(480, Number(body.duration_minutes))) : Number(existing.duration_minutes);
      const passPercent =
        body.pass_percent !== undefined ? Math.max(0, Math.min(100, Number(body.pass_percent))) : Number(existing.pass_percent);
      const maxAttempts =
        body.max_attempts !== undefined ? Math.max(1, Math.min(20, Number(body.max_attempts))) : Number(existing.max_attempts);
      const shuffleQuestions =
        body.shuffle_questions !== undefined ? (body.shuffle_questions ? 1 : 0) : Number(existing.shuffle_questions);
      const shuffleOptions =
        body.shuffle_options !== undefined ? (body.shuffle_options ? 1 : 0) : Number(existing.shuffle_options);
      const allowReview = body.allow_review !== undefined ? (body.allow_review ? 1 : 0) : Number(existing.allow_review);
      const showResultsMode = ['immediate', 'after_close', 'teacher_review'].includes(String(body.show_results_mode))
        ? String(body.show_results_mode)
        : String(existing.show_results_mode);
      const status = ['draft', 'published', 'archived'].includes(String(body.status))
        ? String(body.status)
        : String(existing.status);
      const examKind: ExamKind =
        body.exam_kind !== undefined
          ? body.exam_kind === 'homework'
            ? 'homework'
            : 'exam'
          : existing.exam_kind === 'homework'
            ? 'homework'
            : 'exam';
      const opensAt = body.opens_at !== undefined ? (body.opens_at ? String(body.opens_at) : null) : (existing.opens_at as string | null);
      const closesAt = body.closes_at !== undefined ? (body.closes_at ? String(body.closes_at) : null) : (existing.closes_at as string | null);

      if (status === 'published') {
        const qCount = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM questions WHERE exam_id = ?`)
          .bind(examDetailMatch.id)
          .first<{ cnt: number }>();
        if (Number(qCount?.cnt ?? 0) === 0) {
          throw new HttpError(400, 'لا يمكن نشر امتحان بدون أسئلة — أضف سؤالًا واحدًا على الأقل');
        }
      }

      await env.DB.prepare(
        `UPDATE exams
         SET title = ?, description = ?, subject = ?, exam_kind = ?, duration_minutes = ?, pass_percent = ?, max_attempts = ?,
             shuffle_questions = ?, shuffle_options = ?, show_results_mode = ?, allow_review = ?, status = ?,
             opens_at = ?, closes_at = ?, updated_at = ?
         WHERE id = ?`
      )
        .bind(
          title,
          description,
          subject,
          examKind,
          durationMinutes,
          passPercent,
          maxAttempts,
          shuffleQuestions,
          shuffleOptions,
          showResultsMode,
          allowReview,
          status,
          opensAt,
          closesAt,
          nowIso(),
          examDetailMatch.id
        )
        .run();

      if (Array.isArray(body.grade_ids)) {
        const gids = body.grade_ids.map((g) => cleanString(g, 60)).filter(Boolean);
        await env.DB.prepare(`DELETE FROM exam_grades WHERE exam_id = ?`).bind(examDetailMatch.id).run();
        for (const gid of new Set(gids)) {
          await env.DB.prepare(`INSERT OR IGNORE INTO exam_grades (exam_id, grade_id) VALUES (?, ?)`).bind(examDetailMatch.id, gid).run();
        }
      }

      return json({ ok: true });
    }

    if (examDetailMatch && method === 'DELETE') {
      const teacher = await requireTeacher(req, env);
      const res = await env.DB.prepare(`DELETE FROM exams WHERE id = ? AND teacher_id = ?`)
        .bind(examDetailMatch.id, teacher.id)
        .run();
      if (res.meta?.changes === 0) throw new HttpError(404, 'الامتحان غير موجود');
      await logAudit(env, teacher.id, 'teacher', 'exam_deleted', `حذف امتحان`, { exam_id: examDetailMatch.id });
      return json({ ok: true });
    }

    const examDupMatch = matchPath('/api/teacher/exams/:id/duplicate', path);
    if (method === 'POST' && examDupMatch) {
      const teacher = await requireTeacher(req, env);
      const orig = await env.DB.prepare(`SELECT * FROM exams WHERE id = ? AND teacher_id = ?`)
        .bind(examDupMatch.id, teacher.id)
        .first<Record<string, unknown>>();
      if (!orig) throw new HttpError(404, 'الامتحان غير موجود');

      const newExamId = generateId('exm');
      const stamp = nowIso();
      await env.DB.prepare(
        `INSERT INTO exams (
           id, teacher_id, title, description, subject, exam_kind, duration_minutes, pass_percent, max_attempts,
           shuffle_questions, shuffle_options, show_results_mode, allow_review, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`
      )
        .bind(
          newExamId,
          teacher.id,
          `${String(orig.title)} (نسخة)`,
          String(orig.description ?? ''),
          String(orig.subject),
          orig.exam_kind === 'homework' ? 'homework' : 'exam',
          Number(orig.duration_minutes),
          Number(orig.pass_percent),
          Number(orig.max_attempts),
          Number(orig.shuffle_questions),
          Number(orig.shuffle_options),
          String(orig.show_results_mode),
          Number(orig.allow_review),
          stamp,
          stamp
        )
        .run();

      const { results: eg } = await env.DB.prepare(`SELECT grade_id FROM exam_grades WHERE exam_id = ?`).bind(examDupMatch.id).all<{ grade_id: string }>();
      for (const r of eg) {
        await env.DB.prepare(`INSERT OR IGNORE INTO exam_grades (exam_id, grade_id) VALUES (?, ?)`).bind(newExamId, r.grade_id).run();
      }

      const { results: qs } = await env.DB.prepare(`SELECT * FROM questions WHERE exam_id = ? ORDER BY order_index`).bind(examDupMatch.id).all<Record<string, unknown>>();
      for (const q of qs) {
        await env.DB.prepare(
          `INSERT INTO questions (
             id, exam_id, order_index, question_type, prompt, options_json, correct_answer, explanation, image_key, points, auto_grade, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            generateId('q'),
            newExamId,
            Number(q.order_index),
            String(q.question_type),
            String(q.prompt),
            String(q.options_json ?? '[]'),
            String(q.correct_answer ?? ''),
            String(q.explanation ?? ''),
            q.image_key ? String(q.image_key) : null,
            Number(q.points),
            Number(q.auto_grade),
            stamp,
            stamp
          )
          .run();
      }

      return json({ id: newExamId }, 201);
    }

    // Questions CRUD
    const examQuestionsMatch = matchPath('/api/teacher/exams/:id/questions', path);
    if (method === 'POST' && examQuestionsMatch) {
      const teacher = await requireTeacher(req, env);
      const exam = await env.DB.prepare(`SELECT id FROM exams WHERE id = ? AND teacher_id = ?`)
        .bind(examQuestionsMatch.id, teacher.id)
        .first();
      if (!exam) throw new HttpError(404, 'الامتحان غير موجود');

      const body = await readJson(req);
      const questionType = String(body.question_type ?? 'mcq') as QuestionType;
      if (!['mcq', 'true_false', 'short_answer', 'essay'].includes(questionType)) {
        throw new HttpError(400, 'نوع السؤال غير صالح');
      }
      const prompt = cleanString(body.prompt, 4000);
      if (prompt.length < 2) throw new HttpError(400, 'يرجى كتابة نص السؤال');
      const points = Math.max(0.25, Math.min(1000, Number(body.points ?? 1)));
      const explanation = cleanString(body.explanation || '', 1500);
      const imageKey = body.image_key ? cleanString(body.image_key, 120) : null;

      let options: QuestionOption[] = [];
      let correctAnswer = cleanString(body.correct_answer ?? '', 1000);
      let autoGrade = questionType === 'essay' ? 0 : body.auto_grade === false ? 0 : 1;

      if (questionType === 'mcq') {
        const rawOpts = Array.isArray(body.options) ? body.options : [];
        options = rawOpts
          .map((o, idx) => ({
            id: cleanString((o as QuestionOption)?.id || `opt_${idx + 1}`, 40),
            text: cleanString((o as QuestionOption)?.text || '', 500),
          }))
          .filter((o) => o.text.length > 0);
        if (options.length < 2) throw new HttpError(400, 'يجب إضافة خيارين على الأقل لسؤال الاختيار من متعدد');
        if (!options.some((o) => o.id === correctAnswer)) {
          throw new HttpError(400, 'يرجى تحديد الإجابة الصحيحة من بين الخيارات');
        }
      } else if (questionType === 'true_false') {
        options = [
          { id: 'true', text: 'صواب' },
          { id: 'false', text: 'خطأ' },
        ];
        if (!['true', 'false'].includes(correctAnswer)) {
          throw new HttpError(400, 'يرجى تحديد الإجابة الصحيحة (صواب أو خطأ)');
        }
      } else if (questionType === 'short_answer' && autoGrade && !correctAnswer) {
        autoGrade = 0;
      }

      const maxOrd = await env.DB.prepare(`SELECT COALESCE(MAX(order_index), -1) AS m FROM questions WHERE exam_id = ?`)
        .bind(examQuestionsMatch.id)
        .first<{ m: number }>();

      const qId = generateId('q');
      const stamp = nowIso();
      await env.DB.prepare(
        `INSERT INTO questions (
           id, exam_id, order_index, question_type, prompt, options_json, correct_answer,
           explanation, image_key, points, auto_grade, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          qId,
          examQuestionsMatch.id,
          Number(maxOrd?.m ?? -1) + 1,
          questionType,
          prompt,
          JSON.stringify(options),
          correctAnswer,
          explanation,
          imageKey,
          points,
          autoGrade,
          stamp,
          stamp
        )
        .run();

      await env.DB.prepare(`UPDATE exams SET updated_at = ? WHERE id = ?`).bind(stamp, examQuestionsMatch.id).run();
      return json({ id: qId }, 201);
    }

    const questionMatch = matchPath('/api/teacher/questions/:qid', path);
    if (questionMatch && method === 'PATCH') {
      const teacher = await requireTeacher(req, env);
      const q = await env.DB.prepare(
        `SELECT q.*, e.teacher_id FROM questions q INNER JOIN exams e ON e.id = q.exam_id WHERE q.id = ?`
      )
        .bind(questionMatch.qid)
        .first<Record<string, unknown>>();
      if (!q || String(q.teacher_id) !== teacher.id) throw new HttpError(404, 'السؤال غير موجود');

      const body = await readJson(req);
      const prompt = body.prompt !== undefined ? cleanString(body.prompt, 4000) : String(q.prompt);
      const points = body.points !== undefined ? Math.max(0.25, Math.min(1000, Number(body.points))) : Number(q.points);
      const explanation = body.explanation !== undefined ? cleanString(body.explanation, 1500) : String(q.explanation ?? '');
      const correctAnswer = body.correct_answer !== undefined ? cleanString(body.correct_answer, 1000) : String(q.correct_answer ?? '');
      const optionsJson = Array.isArray(body.options) ? JSON.stringify(body.options) : String(q.options_json ?? '[]');
      const imageKey = body.image_key !== undefined ? (body.image_key ? cleanString(body.image_key, 120) : null) : (q.image_key ? String(q.image_key) : null);
      const autoGrade = body.auto_grade !== undefined ? (body.auto_grade ? 1 : 0) : Number(q.auto_grade);

      await env.DB.prepare(
        `UPDATE questions SET prompt = ?, options_json = ?, correct_answer = ?, explanation = ?, image_key = ?, points = ?, auto_grade = ?, updated_at = ?
         WHERE id = ?`
      )
        .bind(prompt, optionsJson, correctAnswer, explanation, imageKey, points, autoGrade, nowIso(), questionMatch.qid)
        .run();

      return json({ ok: true });
    }

    if (questionMatch && method === 'DELETE') {
      const teacher = await requireTeacher(req, env);
      const q = await env.DB.prepare(
        `SELECT q.id, q.exam_id, e.teacher_id FROM questions q INNER JOIN exams e ON e.id = q.exam_id WHERE q.id = ?`
      )
        .bind(questionMatch.qid)
        .first<{ id: string; exam_id: string; teacher_id: string }>();
      if (!q || q.teacher_id !== teacher.id) throw new HttpError(404, 'السؤال غير موجود');
      await env.DB.prepare(`DELETE FROM questions WHERE id = ?`).bind(q.id).run();
      await env.DB.prepare(`UPDATE exams SET updated_at = ? WHERE id = ?`).bind(nowIso(), q.exam_id).run();
      return json({ ok: true });
    }

    // Teacher Attempts, Grading & CSV Export
    const examAttemptsMatch = matchPath('/api/teacher/exams/:id/attempts', path);
    if (method === 'GET' && examAttemptsMatch) {
      const teacher = await requireTeacher(req, env);
      const exam = await env.DB.prepare(`SELECT id, title, pass_percent FROM exams WHERE id = ? AND teacher_id = ?`)
        .bind(examAttemptsMatch.id, teacher.id)
        .first();
      if (!exam) throw new HttpError(404, 'الامتحان غير موجود');
      await expireStaleAttemptsForExam(env, examAttemptsMatch.id);

      const { results } = await env.DB.prepare(
        `SELECT a.*, u.full_name AS student_name, u.identifier AS student_identifier, g.name_ar AS grade_name_ar
         FROM attempts a
         INNER JOIN users u ON u.id = a.student_id
         LEFT JOIN grades g ON g.id = u.grade_id
         WHERE a.exam_id = ?
         ORDER BY COALESCE(a.submitted_at, a.started_at) DESC`
      )
        .bind(examAttemptsMatch.id)
        .all();

      return json({ exam, attempts: results });
    }

    const grantExtraMatch = matchPath('/api/teacher/exams/:id/grant-extra-attempt', path);
    if (method === 'POST' && grantExtraMatch) {
      const teacher = await requireTeacher(req, env);
      const exam = await env.DB.prepare(`SELECT id, title FROM exams WHERE id = ? AND teacher_id = ?`)
        .bind(grantExtraMatch.id, teacher.id)
        .first<{ id: string; title: string }>();
      if (!exam) throw new HttpError(404, 'الامتحان غير موجود');

      const body = await readJson(req);
      const studentId = cleanString(body.student_id, 100);
      const count = Math.max(1, Math.min(10, Math.floor(Number(body.count ?? 1))));
      const student = await env.DB.prepare(`SELECT id, full_name FROM users WHERE id = ? AND role = 'student'`)
        .bind(studentId)
        .first<{ id: string; full_name: string }>();
      if (!student) throw new HttpError(404, 'الطالب غير موجود');

      await addExtraAttemptsForStudent(env, exam.id, student.id, count);
      await logAudit(
        env,
        teacher.id,
        'teacher',
        'extra_attempt_granted',
        `منح ${count} محاولة إضافية للطالب (${student.full_name}) في امتحان (${exam.title})`
      );
      return json({ ok: true });
    }

    if (method === 'GET' && path === '/api/teacher/extra-attempt-requests') {
      const teacher = await requireTeacher(req, env);
      const { results } = await env.DB.prepare(
        `SELECT r.id, r.exam_id, e.title AS exam_title, r.student_id, u.full_name AS student_name,
                u.identifier AS student_identifier, g.name_ar AS grade_name_ar,
                r.reason, r.status, r.granted_count, r.requested_at, r.resolved_at, r.resolution_note
         FROM extra_attempt_requests r
         INNER JOIN exams e ON e.id = r.exam_id
         INNER JOIN users u ON u.id = r.student_id
         LEFT JOIN grades g ON g.id = u.grade_id
         WHERE e.teacher_id = ?
         ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.requested_at DESC`
      )
        .bind(teacher.id)
        .all();
      return json({ requests: results });
    }

    const extraApproveMatch = matchPath('/api/teacher/extra-attempt-requests/:id/approve', path);
    if (method === 'POST' && extraApproveMatch) {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const count = Math.max(1, Math.min(10, Math.floor(Number(body.granted_count ?? 1))));
      const note = cleanString(body.note ?? '', 250);

      const reqRow = await env.DB.prepare(
        `SELECT r.id, r.exam_id, r.student_id, r.status, e.title AS exam_title, e.teacher_id, u.full_name AS student_name
         FROM extra_attempt_requests r
         INNER JOIN exams e ON e.id = r.exam_id
         INNER JOIN users u ON u.id = r.student_id
         WHERE r.id = ?`
      )
        .bind(extraApproveMatch.id)
        .first<{ id: string; exam_id: string; student_id: string; status: string; exam_title: string; teacher_id: string; student_name: string }>();
      if (!reqRow || reqRow.teacher_id !== teacher.id) throw new HttpError(404, 'الطلب غير موجود');
      if (reqRow.status !== 'pending') throw new HttpError(409, 'تم التعامل مع هذا الطلب مسبقًا');

      await addExtraAttemptsForStudent(env, reqRow.exam_id, reqRow.student_id, count);
      await env.DB.prepare(
        `UPDATE extra_attempt_requests SET status = 'approved', granted_count = ?, resolved_at = ?, resolved_by = ?, resolution_note = ? WHERE id = ?`
      )
        .bind(count, nowIso(), teacher.id, note, reqRow.id)
        .run();

      await logAudit(
        env,
        teacher.id,
        'teacher',
        'extra_attempt_approved',
        `الموافقة على منح ${count} محاولة إضافية للطالب (${reqRow.student_name}) في امتحان (${reqRow.exam_title})`
      );
      return json({ ok: true });
    }

    const extraRejectMatch = matchPath('/api/teacher/extra-attempt-requests/:id/reject', path);
    if (method === 'POST' && extraRejectMatch) {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const note = cleanString(body.note ?? '', 250);
      const reqRow = await env.DB.prepare(
        `SELECT r.id, e.teacher_id FROM extra_attempt_requests r INNER JOIN exams e ON e.id = r.exam_id WHERE r.id = ?`
      )
        .bind(extraRejectMatch.id)
        .first<{ id: string; teacher_id: string }>();
      if (!reqRow || reqRow.teacher_id !== teacher.id) throw new HttpError(404, 'الطلب غير موجود');
      await env.DB.prepare(
        `UPDATE extra_attempt_requests SET status = 'rejected', resolved_at = ?, resolved_by = ?, resolution_note = ? WHERE id = ? AND status = 'pending'`
      )
        .bind(nowIso(), teacher.id, note, extraRejectMatch.id)
        .run();
      return json({ ok: true });
    }

    const exportCsvMatch = matchPath('/api/teacher/exams/:id/export-csv', path);
    if (method === 'GET' && exportCsvMatch) {
      const teacher = await requireTeacher(req, env);
      const exam = await env.DB.prepare(`SELECT id, title FROM exams WHERE id = ? AND teacher_id = ?`)
        .bind(exportCsvMatch.id, teacher.id)
        .first<{ id: string; title: string }>();
      if (!exam) throw new HttpError(404, 'الامتحان غير موجود');
      await expireStaleAttemptsForExam(env, exam.id);

      const { results } = await env.DB.prepare(
        `SELECT u.full_name, u.identifier, g.name_ar AS grade_name, a.attempt_number, a.status,
                a.score_earned, a.score_total, a.percentage, a.passed, a.started_at, a.submitted_at
         FROM attempts a
         INNER JOIN users u ON u.id = a.student_id
         LEFT JOIN grades g ON g.id = u.grade_id
         WHERE a.exam_id = ?
         ORDER BY u.full_name, a.attempt_number`
      )
        .bind(exam.id)
        .all<Record<string, unknown>>();

      const headers = ['اسم الطالب', 'اسم المستخدم', 'الصف الدراسي', 'رقم المحاولة', 'الحالة', 'الدرجة', 'الدرجة الكلية', 'النسبة %', 'النتيجة', 'تاريخ البدء', 'تاريخ التسليم'];
      const lines = [headers.map(csvEscape).join(',')];
      for (const r of results) {
        const passLabel = r.passed === 1 ? 'ناجح' : r.passed === 0 ? 'راسب' : 'قيد التصحيح';
        lines.push(
          [
            r.full_name,
            r.identifier,
            r.grade_name ?? '',
            r.attempt_number,
            r.status,
            r.score_earned,
            r.score_total,
            r.percentage,
            passLabel,
            r.started_at,
            r.submitted_at ?? '',
          ]
            .map(csvEscape)
            .join(',')
        );
      }

      const bom = '\uFEFF';
      return new Response(bom + lines.join('\r\n'), {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="gendy-results-${exam.id}.csv"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    const teacherAttemptMatch = matchPath('/api/teacher/attempts/:attemptId', path);
    if (teacherAttemptMatch && method === 'GET') {
      const teacher = await requireTeacher(req, env);
      const detail = await loadAttemptDetail(env, teacherAttemptMatch.attemptId, teacher);
      return json({ attempt: detail });
    }

    if (teacherAttemptMatch && method === 'DELETE') {
      const teacher = await requireTeacher(req, env);
      const own = await env.DB.prepare(
        `SELECT a.id FROM attempts a INNER JOIN exams e ON e.id = a.exam_id WHERE a.id = ? AND e.teacher_id = ?`
      )
        .bind(teacherAttemptMatch.attemptId, teacher.id)
        .first();
      if (!own) throw new HttpError(404, 'المحاولة غير موجودة');
      await env.DB.prepare(`DELETE FROM attempts WHERE id = ?`).bind(teacherAttemptMatch.attemptId).run();
      await logAudit(env, teacher.id, 'teacher', 'attempt_deleted', 'حذف محاولة طالب لإتاحة إعادة الاختبار', { attempt_id: teacherAttemptMatch.attemptId });
      return json({ ok: true });
    }

    const gradeAttemptMatch = matchPath('/api/teacher/attempts/:attemptId/grade', path);
    if (method === 'POST' && gradeAttemptMatch) {
      const teacher = await requireTeacher(req, env);
      const row = await env.DB.prepare(
        `SELECT a.id, a.exam_id, e.pass_percent, e.teacher_id
         FROM attempts a INNER JOIN exams e ON e.id = a.exam_id
         WHERE a.id = ?`
      )
        .bind(gradeAttemptMatch.attemptId)
        .first<{ id: string; exam_id: string; pass_percent: number; teacher_id: string }>();
      if (!row || row.teacher_id !== teacher.id) throw new HttpError(404, 'المحاولة غير موجودة');

      const body = await readJson(req);
      const grades = Array.isArray(body.grades) ? body.grades : [];
      const feedback = cleanString(body.teacher_feedback ?? '', 1500);
      const stamp = nowIso();

      for (const item of grades) {
        const g = item as { question_id?: string; points_awarded?: number; teacher_comment?: string };
        if (!g.question_id) continue;
        const q = await env.DB.prepare(`SELECT points FROM questions WHERE id = ? AND exam_id = ?`)
          .bind(g.question_id, row.exam_id)
          .first<{ points: number }>();
        if (!q) continue;
        const pts = Math.max(0, Math.min(Number(q.points), Number(g.points_awarded ?? 0)));
        const comment = cleanString(g.teacher_comment ?? '', 1000);
        const isCorrect = pts >= Number(q.points) ? 1 : pts > 0 ? null : 0;

        const existing = await env.DB.prepare(
          `SELECT id FROM attempt_answers WHERE attempt_id = ? AND question_id = ?`
        )
          .bind(row.id, g.question_id)
          .first<{ id: string }>();
        if (existing) {
          await env.DB.prepare(
            `UPDATE attempt_answers SET points_awarded = ?, is_correct = ?, teacher_comment = ?, updated_at = ? WHERE id = ?`
          )
            .bind(pts, isCorrect, comment, stamp, existing.id)
            .run();
        } else {
          await env.DB.prepare(
            `INSERT INTO attempt_answers (id, attempt_id, question_id, answer_value, is_correct, points_awarded, teacher_comment, updated_at)
             VALUES (?, ?, ?, '', ?, ?, ?, ?)`
          )
            .bind(generateId('ans'), row.id, g.question_id, isCorrect, pts, comment, stamp)
            .run();
        }
      }

      await env.DB.prepare(`UPDATE attempts SET teacher_feedback = ? WHERE id = ?`).bind(feedback, row.id).run();
      await recomputeAttemptTotals(env, row.id, Number(row.pass_percent), true);
      await logAudit(env, teacher.id, 'teacher', 'attempt_graded', 'تم حفظ تصحيح وملاحظات المعلم لمحاولة طالب', { attempt_id: row.id });
      const detail = await loadAttemptDetail(env, row.id, teacher);
      return json({ attempt: detail });
    }

    const reopenAttemptMatch = matchPath('/api/teacher/attempts/:attemptId/reopen', path);
    if (method === 'POST' && reopenAttemptMatch) {
      const teacher = await requireTeacher(req, env);
      const row = await env.DB.prepare(
        `SELECT a.id, e.duration_minutes, e.teacher_id FROM attempts a INNER JOIN exams e ON e.id = a.exam_id WHERE a.id = ?`
      )
        .bind(reopenAttemptMatch.attemptId)
        .first<{ id: string; duration_minutes: number; teacher_id: string }>();
      if (!row || row.teacher_id !== teacher.id) throw new HttpError(404, 'المحاولة غير موجودة');
      const body = await readJson(req);
      const extraMinutes = Math.max(5, Math.min(240, Number(body.extra_minutes ?? row.duration_minutes)));
      await env.DB.prepare(
        `UPDATE attempts SET status = 'in_progress', expires_at = ?, submitted_at = NULL, graded_at = NULL WHERE id = ?`
      )
        .bind(futureIso(extraMinutes * 60 * 1000), row.id)
        .run();
      await logAudit(env, teacher.id, 'teacher', 'attempt_reopened', `إعادة فتح محاولة طالب لمدة ${extraMinutes} دقيقة إضافية`);
      return json({ ok: true });
    }

    // Announcements
    if (method === 'GET' && path === '/api/teacher/announcements') {
      const teacher = await requireTeacher(req, env);
      const { results } = await env.DB.prepare(
        `SELECT n.id, n.title, n.body, n.grade_id, g.name_ar AS grade_name_ar, n.created_at
         FROM announcements n LEFT JOIN grades g ON g.id = n.grade_id
         WHERE n.teacher_id = ? ORDER BY n.created_at DESC`
      )
        .bind(teacher.id)
        .all();
      return json({ announcements: results });
    }

    if (method === 'POST' && path === '/api/teacher/announcements') {
      const teacher = await requireTeacher(req, env);
      const body = await readJson(req);
      const title = cleanString(body.title, 180);
      const content = cleanString(body.body, 2000);
      const gradeId = body.grade_id ? cleanString(body.grade_id, 60) : null;
      if (!title || !content) throw new HttpError(400, 'يرجى إدخال عنوان التنبيه ونصه');
      const id = generateId('ann');
      await env.DB.prepare(
        `INSERT INTO announcements (id, teacher_id, title, body, grade_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      )
        .bind(id, teacher.id, title, content, gradeId, nowIso())
        .run();
      return json({ id }, 201);
    }

    const annDelMatch = matchPath('/api/teacher/announcements/:id', path);
    if (method === 'DELETE' && annDelMatch) {
      const teacher = await requireTeacher(req, env);
      await env.DB.prepare(`DELETE FROM announcements WHERE id = ? AND teacher_id = ?`)
        .bind(annDelMatch.id, teacher.id)
        .run();
      return json({ ok: true });
    }

    // 13. Student Endpoints
    if (method === 'GET' && path === '/api/student/overview') {
      const student = await requireStudent(req, env);
      await expireStaleAttemptsForStudent(env, student.id);

      const { results: notices } = await env.DB.prepare(
        `SELECT n.id, n.title, n.body, n.grade_id, g.name_ar AS grade_name_ar, n.created_at
         FROM announcements n LEFT JOIN grades g ON g.id = n.grade_id
         WHERE n.grade_id IS NULL OR n.grade_id = ?
         ORDER BY n.created_at DESC LIMIT 6`
      )
        .bind(student.grade_id)
        .all();

      const stats = await env.DB.prepare(
        `SELECT
           COUNT(*) AS attempts_total,
           SUM(CASE WHEN status = 'graded' THEN 1 ELSE 0 END) AS graded_count,
           AVG(CASE WHEN status = 'graded' THEN percentage ELSE NULL END) AS avg_percentage
         FROM attempts WHERE student_id = ?`
      )
        .bind(student.id)
        .first<{ attempts_total: number; graded_count: number; avg_percentage: number | null }>();

      return json({
        announcements: notices,
        attempts_total: Number(stats?.attempts_total ?? 0),
        graded_count: Number(stats?.graded_count ?? 0),
        avg_percentage: stats?.avg_percentage !== null && stats?.avg_percentage !== undefined ? Math.round(Number(stats.avg_percentage) * 10) / 10 : null,
      });
    }

    if (method === 'GET' && path === '/api/student/exams') {
      const student = await requireStudent(req, env);
      await expireStaleAttemptsForStudent(env, student.id);

      const { results } = await env.DB.prepare(
        `SELECT e.*,
                (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) AS question_count,
                (SELECT COALESCE(SUM(q.points), 0) FROM questions q WHERE q.exam_id = e.id) AS total_points
         FROM exams e
         INNER JOIN exam_grades eg ON eg.exam_id = e.id
         WHERE eg.grade_id = ? AND e.status = 'published'
         ORDER BY e.created_at DESC`
      )
        .bind(student.grade_id)
        .all<Record<string, unknown>>();

      const { results: myAttempts } = await env.DB.prepare(
        `SELECT id, exam_id, status, percentage, started_at, submitted_at, attempt_number
         FROM attempts WHERE student_id = ? ORDER BY attempt_number DESC`
      )
        .bind(student.id)
        .all<{ id: string; exam_id: string; status: string; percentage: number; attempt_number: number }>();

      const { results: extraRows } = await env.DB.prepare(
        `SELECT exam_id, extra_attempts FROM student_extra_attempts WHERE student_id = ?`
      )
        .bind(student.id)
        .all<{ exam_id: string; extra_attempts: number }>();
      const extraMap = new Map(extraRows.map((r) => [r.exam_id, Number(r.extra_attempts ?? 0)]));

      const { results: pendingReqs } = await env.DB.prepare(
        `SELECT exam_id FROM extra_attempt_requests WHERE student_id = ? AND status = 'pending'`
      )
        .bind(student.id)
        .all<{ exam_id: string }>();
      const pendingSet = new Set(pendingReqs.map((r) => r.exam_id));

      const now = Date.now();
      const exams = results.map((e) => {
        const eid = String(e.id);
        const list = myAttempts.filter((a) => a.exam_id === eid);
        const inProgress = list.find((a) => a.status === 'in_progress') ?? null;
        const latest = list[0] ?? null;
        const showMode = String(e.show_results_mode);
        const closesAt = e.closes_at ? String(e.closes_at) : null;
        const opensAt = e.opens_at ? String(e.opens_at) : null;

        let isOpenNow = true;
        let availabilityNote: string | null = null;
        if (opensAt && Date.parse(opensAt) > now) {
          isOpenNow = false;
          availabilityNote = `يبدأ في ${new Date(opensAt).toLocaleString('ar-EG')}`;
        } else if (closesAt && Date.parse(closesAt) <= now) {
          isOpenNow = false;
          availabilityNote = 'انتهت فترة الامتحان';
        }

        const gradedScores = list
          .filter((a) => {
            if (a.status === 'in_progress') return false;
            if (showMode === 'after_close' && closesAt && Date.parse(closesAt) > now) return false;
            if (showMode === 'teacher_review' && a.status !== 'graded') return false;
            return true;
          })
          .map((a) => Number(a.percentage ?? 0));

        const maxAttempts = Number(e.max_attempts);
        const extraGranted = extraMap.get(eid) ?? 0;
        const effectiveMax = maxAttempts + extraGranted;
        return {
          ...e,
          duration_minutes: Number(e.duration_minutes),
          pass_percent: Number(e.pass_percent),
          max_attempts: maxAttempts,
          extra_attempts_granted: extraGranted,
          effective_max_attempts: effectiveMax,
          pending_extra_attempt_request: pendingSet.has(eid),
          question_count: Number(e.question_count ?? 0),
          total_points: Number(e.total_points ?? 0),
          shuffle_questions: Boolean(e.shuffle_questions),
          shuffle_options: Boolean(e.shuffle_options),
          allow_review: Boolean(e.allow_review),
          attempts_used: list.length,
          attempts_remaining: Math.max(0, effectiveMax - list.length),
          in_progress_attempt_id: inProgress?.id ?? null,
          latest_attempt_id: latest?.id ?? null,
          latest_attempt_status: latest?.status ?? null,
          best_percentage: gradedScores.length > 0 ? Math.max(...gradedScores) : null,
          is_open_now: isOpenNow,
          availability_note: availabilityNote,
        };
      });

      return json({ exams });
    }

    const reqExtraMatch = matchPath('/api/student/exams/:id/request-extra-attempt', path);
    if (method === 'POST' && reqExtraMatch) {
      const student = await requireStudent(req, env);
      const exam = await env.DB.prepare(
        `SELECT e.id, e.title FROM exams e INNER JOIN exam_grades eg ON eg.exam_id = e.id
         WHERE e.id = ? AND eg.grade_id = ? AND e.status = 'published'`
      )
        .bind(reqExtraMatch.id, student.grade_id)
        .first<{ id: string; title: string }>();
      if (!exam) throw new HttpError(404, 'الامتحان غير متاح لصفك الدراسي');

      const pending = await env.DB.prepare(
        `SELECT id FROM extra_attempt_requests WHERE exam_id = ? AND student_id = ? AND status = 'pending' LIMIT 1`
      )
        .bind(exam.id, student.id)
        .first();
      if (pending) {
        return json({ ok: true, message: 'لديك طلب محاولة إضافية قيد المراجعة بالفعل لدى المعلم.' });
      }

      const body = await readJson(req);
      const reason = cleanString(body.reason ?? '', 400);
      await env.DB.prepare(
        `INSERT INTO extra_attempt_requests (id, exam_id, student_id, reason, status, requested_at)
         VALUES (?, ?, ?, ?, 'pending', ?)`
      )
        .bind(generateId('exrq'), exam.id, student.id, reason, nowIso())
        .run();

      await logAudit(
        env,
        student.id,
        'student',
        'extra_attempt_requested',
        `طلب محاولة إضافية من الطالب (${student.full_name}) في امتحان (${exam.title})`
      );
      return json({ ok: true, message: 'تم إرسال طلب المحاولة الإضافية إلى المعلم وبانتظار موافقته.' }, 201);
    }

    const startExamMatch = matchPath('/api/student/exams/:id/start', path);
    if (method === 'POST' && startExamMatch) {
      const student = await requireStudent(req, env);
      await expireStaleAttemptsForStudent(env, student.id);

      const exam = await env.DB.prepare(
        `SELECT e.* FROM exams e
         INNER JOIN exam_grades eg ON eg.exam_id = e.id
         WHERE e.id = ? AND eg.grade_id = ? AND e.status = 'published'`
      )
        .bind(startExamMatch.id, student.grade_id)
        .first<Omit<ExamRecord, 'shuffle_questions' | 'shuffle_options'> & { shuffle_questions: number; shuffle_options: number }>();

      if (!exam) throw new HttpError(404, 'الامتحان غير متاح لصفك الدراسي');

      // Resume active attempt if exists
      const active = await env.DB.prepare(
        `SELECT id FROM attempts WHERE exam_id = ? AND student_id = ? AND status = 'in_progress' LIMIT 1`
      )
        .bind(exam.id, student.id)
        .first<{ id: string }>();
      if (active) {
        return json({ attempt: await loadAttemptDetail(env, active.id, student) });
      }

      const now = Date.now();
      if (exam.opens_at && Date.parse(exam.opens_at) > now) {
        throw new HttpError(403, 'لم يحن موعد فتح هذا الامتحان بعد');
      }
      if (exam.closes_at && Date.parse(exam.closes_at) <= now) {
        throw new HttpError(403, 'انتهى موعد هذا الامتحان');
      }

      const used = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM attempts WHERE exam_id = ? AND student_id = ?`)
        .bind(exam.id, student.id)
        .first<{ cnt: number }>();
      const usedCount = Number(used?.cnt ?? 0);
      const extraGranted = await getExtraAttemptsForStudent(env, exam.id, student.id);
      if (usedCount >= Number(exam.max_attempts) + extraGranted) {
        throw new HttpError(403, 'استنفدت جميع المحاولات المسموح بها لهذا الامتحان — يمكنك طلب محاولة إضافية من المعلم');
      }

      const { results: qRows } = await env.DB.prepare(
        `SELECT id, options_json FROM questions WHERE exam_id = ? ORDER BY order_index, created_at`
      )
        .bind(exam.id)
        .all<{ id: string; options_json: string }>();
      if (qRows.length === 0) throw new HttpError(400, 'لا توجد أسئلة مضافة في هذا الامتحان');

      let questionOrder = qRows.map((q) => q.id);
      if (exam.shuffle_questions) {
        questionOrder = shuffleArray(questionOrder);
      }
      const optionOrders: Record<string, string[]> = {};
      if (exam.shuffle_options) {
        for (const q of qRows) {
          try {
            const opts = JSON.parse(q.options_json || '[]') as QuestionOption[];
            if (opts.length > 1) {
              optionOrders[q.id] = shuffleArray(opts.map((o) => o.id));
            }
          } catch {
            // ignore
          }
        }
      }

      const attemptId = generateId('att');
      const startedAt = nowIso();
      let deadlineMs = now + Number(exam.duration_minutes) * 60 * 1000;
      if (exam.closes_at) {
        deadlineMs = Math.min(deadlineMs, Date.parse(exam.closes_at));
      }
      const expiresAt = new Date(deadlineMs).toISOString();

      await env.DB.prepare(
        `INSERT INTO attempts (
           id, exam_id, student_id, attempt_number, status, question_order_json, option_orders_json, started_at, expires_at
         ) VALUES (?, ?, ?, ?, 'in_progress', ?, ?, ?, ?)`
      )
        .bind(
          attemptId,
          exam.id,
          student.id,
          usedCount + 1,
          JSON.stringify(questionOrder),
          JSON.stringify(optionOrders),
          startedAt,
          expiresAt
        )
        .run();

      return json({ attempt: await loadAttemptDetail(env, attemptId, student) }, 201);
    }

    if (method === 'GET' && path === '/api/student/attempts') {
      const student = await requireStudent(req, env);
      await expireStaleAttemptsForStudent(env, student.id);

      const { results } = await env.DB.prepare(
        `SELECT a.id, a.exam_id, e.title AS exam_title, e.subject AS exam_subject,
                e.show_results_mode, e.closes_at, e.pass_percent,
                a.attempt_number, a.status, a.score_earned, a.score_total, a.percentage,
                a.passed, a.needs_manual_grading, a.started_at, a.submitted_at, a.graded_at
         FROM attempts a INNER JOIN exams e ON e.id = a.exam_id
         WHERE a.student_id = ?
         ORDER BY a.started_at DESC`
      )
        .bind(student.id)
        .all<Record<string, unknown>>();

      const now = Date.now();
      const attempts = results.map((r) => {
        const status = String(r.status);
        const showMode = String(r.show_results_mode);
        const closesAt = r.closes_at ? String(r.closes_at) : null;
        let visible = true;
        if (status === 'in_progress') visible = false;
        else if (showMode === 'after_close' && closesAt && Date.parse(closesAt) > now) visible = false;
        else if (showMode === 'teacher_review' && status !== 'graded') visible = false;
        return {
          ...r,
          results_visible: visible,
          score_earned: visible ? Number(r.score_earned ?? 0) : null,
          score_total: Number(r.score_total ?? 0),
          percentage: visible ? Number(r.percentage ?? 0) : null,
          passed: visible && r.passed !== null && r.passed !== undefined ? Boolean(r.passed) : null,
          needs_manual_grading: Boolean(r.needs_manual_grading),
        };
      });

      return json({ attempts });
    }

    const studentAttemptMatch = matchPath('/api/student/attempts/:attemptId', path);
    if (studentAttemptMatch && method === 'GET') {
      const student = await requireStudent(req, env);
      const detail = await loadAttemptDetail(env, studentAttemptMatch.attemptId, student);
      return json({ attempt: detail });
    }

    const saveAnsMatch = matchPath('/api/student/attempts/:attemptId/answers', path);
    if (method === 'PUT' && saveAnsMatch) {
      const student = await requireStudent(req, env);
      const attempt = await env.DB.prepare(
        `SELECT id, exam_id, student_id, status, expires_at FROM attempts WHERE id = ?`
      )
        .bind(saveAnsMatch.attemptId)
        .first<{ id: string; exam_id: string; student_id: string; status: string; expires_at: string }>();

      if (!attempt || attempt.student_id !== student.id) throw new HttpError(404, 'المحاولة غير موجودة');
      if (attempt.status !== 'in_progress') throw new HttpError(409, 'تم تسليم هذه المحاولة بالفعل');
      if (Date.parse(attempt.expires_at) <= Date.now()) {
        await finalizeAndGradeAttempt(env, attempt.id, 'expired');
        throw new HttpError(409, 'انتهى وقت الامتحان وتم تسليم إجاباتك تلقائيًا');
      }

      const body = await readJson(req);
      const list = Array.isArray(body.answers)
        ? body.answers
        : body.question_id
          ? [{ question_id: body.question_id, answer_value: body.answer_value }]
          : [];

      const stamp = nowIso();
      if (list.length > 0) {
        const [{ results: validQs }, { results: existingRows }] = await Promise.all([
          env.DB.prepare(`SELECT id FROM questions WHERE exam_id = ?`).bind(attempt.exam_id).all<{ id: string }>(),
          env.DB.prepare(`SELECT id, question_id, answer_value FROM attempt_answers WHERE attempt_id = ?`)
            .bind(attempt.id)
            .all<{ id: string; question_id: string; answer_value: string }>(),
        ]);

        const validSet = new Set(validQs.map((q) => q.id));
        const existingMap = new Map(existingRows.map((row) => [row.question_id, row]));

        for (const item of list) {
          const entry = item as { question_id?: string; answer_value?: string };
          const qId = cleanString(entry.question_id, 100);
          if (!qId || !validSet.has(qId)) continue;
          const val = String(entry.answer_value ?? '').slice(0, 10000);

          const existing = existingMap.get(qId);
          if (existing) {
            // Skip redundant D1 write when answer did not change
            if (existing.answer_value === val) continue;
            await env.DB.prepare(`UPDATE attempt_answers SET answer_value = ?, updated_at = ? WHERE id = ?`)
              .bind(val, stamp, existing.id)
              .run();
            existing.answer_value = val;
          } else {
            const newId = generateId('ans');
            await env.DB.prepare(
              `INSERT INTO attempt_answers (id, attempt_id, question_id, answer_value, updated_at)
               VALUES (?, ?, ?, ?, ?)`
            )
              .bind(newId, attempt.id, qId, val, stamp)
              .run();
            existingMap.set(qId, { id: newId, question_id: qId, answer_value: val });
          }
        }
      }

      return json({ ok: true, saved_at: stamp });
    }

    const submitMatch = matchPath('/api/student/attempts/:attemptId/submit', path);
    if (method === 'POST' && submitMatch) {
      const student = await requireStudent(req, env);
      const attempt = await env.DB.prepare(
        `SELECT id, student_id, status FROM attempts WHERE id = ?`
      )
        .bind(submitMatch.attemptId)
        .first<{ id: string; student_id: string; status: string }>();
      if (!attempt || attempt.student_id !== student.id) throw new HttpError(404, 'المحاولة غير موجودة');
      if (attempt.status === 'in_progress') {
        await finalizeAndGradeAttempt(env, attempt.id, 'submitted');
        await logAudit(env, student.id, 'student', 'attempt_submitted', `تسليم امتحان من الطالب: ${student.full_name}`, { attempt_id: attempt.id });
      }
      return json({ attempt: await loadAttemptDetail(env, attempt.id, student) });
    }

    // 14. Teacher Student Performance Monitoring, Reports & Safe Backups
    if (method === 'GET' && path === '/api/teacher/monitoring/students/export-csv') {
      const teacher = await requireTeacher(req, env);
      const rows = await buildMonitoringStudents(env, teacher.id, {
        q: url.searchParams.get('q') || '',
        gradeId: url.searchParams.get('grade_id') || '',
        sort: url.searchParams.get('sort') || 'score_desc',
      });
      return buildMonitoringStudentsCsv(rows);
    }

    if (method === 'GET' && path === '/api/teacher/monitoring/students') {
      const teacher = await requireTeacher(req, env);
      const students = await buildMonitoringStudents(env, teacher.id, {
        q: url.searchParams.get('q') || '',
        gradeId: url.searchParams.get('grade_id') || '',
        sort: url.searchParams.get('sort') || 'score_desc',
      });
      return json({ students, generated_at: nowIso() });
    }

    const monStudentCsvMatch = matchPath('/api/teacher/monitoring/students/:id/export-csv', path);
    if (method === 'GET' && monStudentCsvMatch) {
      const teacher = await requireTeacher(req, env);
      const report = await buildStudentDetailedReport(env, teacher.id, monStudentCsvMatch.id);
      if (!report) throw new HttpError(404, 'الطالب غير موجود');
      return buildStudentReportCsv(report);
    }

    const monStudentMatch = matchPath('/api/teacher/monitoring/students/:id', path);
    if (method === 'GET' && monStudentMatch) {
      const teacher = await requireTeacher(req, env);
      const report = await buildStudentDetailedReport(env, teacher.id, monStudentMatch.id);
      if (!report) throw new HttpError(404, 'الطالب غير موجود');
      return json({ report });
    }

    const monExamCsvMatch = matchPath('/api/teacher/monitoring/exams/:id/export-csv', path);
    if (method === 'GET' && monExamCsvMatch) {
      const teacher = await requireTeacher(req, env);
      await expireStaleAttemptsForExam(env, monExamCsvMatch.id);
      const report = await buildExamMonitoringReport(env, teacher.id, monExamCsvMatch.id);
      if (!report) throw new HttpError(404, 'الامتحان غير موجود');
      return buildExamMonitoringCsv(report);
    }

    const monExamMatch = matchPath('/api/teacher/monitoring/exams/:id', path);
    if (method === 'GET' && monExamMatch) {
      const teacher = await requireTeacher(req, env);
      await expireStaleAttemptsForExam(env, monExamMatch.id);
      const report = await buildExamMonitoringReport(env, teacher.id, monExamMatch.id);
      if (!report) throw new HttpError(404, 'الامتحان غير موجود');
      return json({ report });
    }

    if (method === 'GET' && path === '/api/teacher/backup/export-json') {
      const teacher = await requireTeacher(req, env);
      const backup = await buildSafeDatabaseBackup(env);
      await logAudit(env, teacher.id, 'teacher', 'backup_exported', 'تنزيل نسخة احتياطية لقاعدة البيانات (JSON)');
      const stamp = new Date().toISOString().slice(0, 10);
      return new Response(JSON.stringify(backup, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="gendy-backup-${stamp}.json"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    return json({ error: 'المسار غير موجود' }, 404);
  } catch (err) {
    if (err instanceof HttpError) {
      return json({ error: err.message }, err.status);
    }
    console.error('[Gendy API Error]', err);
    return json({ error: 'حدث خطأ داخلي في الخادم، يرجى المحاولة مرة أخرى' }, 500);
  }
}
