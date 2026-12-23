import type { GendyRuntimeEnv } from './db.ts';
import type {
  AttemptStatus,
  ExamKind,
  ExamMonitoringReport,
  ExamMonitoringStudentRow,
  ExamStatus,
  MonitoringExamState,
  StudentDetailedReport,
  StudentMonitoringAttemptRow,
  StudentMonitoringExamRow,
  StudentMonitoringRow,
  StudentSessionLogItem,
  UserStatus,
} from './types.ts';

function csvEscape(value: unknown): string {
  const raw = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function toMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const n = Date.parse(iso);
  return Number.isFinite(n) ? n : null;
}

function normalizeExamState(status: AttemptStatus | null | undefined): MonitoringExamState {
  if (!status) return 'not_started';
  if (status === 'in_progress') return 'in_progress';
  if (status === 'expired') return 'expired';
  return 'submitted';
}

function examStateLabelAr(state: MonitoringExamState): string {
  if (state === 'not_started') return 'لم يبدأ';
  if (state === 'in_progress') return 'جارٍ الحل';
  if (state === 'expired') return 'انتهى الوقت';
  return 'تم التسليم';
}

function formatDurationAr(seconds: number | null): string {
  if (seconds === null || seconds < 0) return '—';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs} س ${remMins} د`;
  }
  return `${mins} د ${secs} ث`;
}

function computeDurationSeconds(
  startedAt: string | null,
  submittedAt: string | null,
  expiresAt: string | null,
  status: string | null
): number | null {
  const start = toMs(startedAt);
  if (start === null) return null;
  let end = toMs(submittedAt);
  if (end === null) {
    if (status === 'expired') {
      end = toMs(expiresAt);
    } else if (status === 'in_progress') {
      end = Date.now();
    }
  }
  if (end === null || end < start) return null;
  return Math.round((end - start) / 1000);
}

function computeSessionStatus(s: {
  logout_at: string | null;
  revoked_at: string | null;
  expires_at: string;
}): StudentSessionLogItem['status'] {
  if (s.logout_at) return 'logged_out';
  if (s.revoked_at) return 'revoked';
  const exp = toMs(s.expires_at);
  if (exp !== null && exp <= Date.now()) return 'expired';
  return 'active';
}

interface RawAttemptStatsRow {
  id: string;
  exam_id: string;
  exam_title: string;
  exam_subject: string;
  exam_kind: string | null;
  student_id: string;
  attempt_number: number;
  status: AttemptStatus;
  started_at: string;
  expires_at: string;
  submitted_at: string | null;
  score_earned: number;
  score_total: number;
  percentage: number;
  passed: number | null;
  needs_manual_grading: number;
  total_questions: number;
  answered_count: number;
  correct_count: number;
  wrong_count: number;
}

export async function buildMonitoringStudents(
  env: GendyRuntimeEnv,
  teacherId: string,
  opts: { q?: string; gradeId?: string; sort?: string } = {}
): Promise<StudentMonitoringRow[]> {
  if (!env.DB) throw new Error('Database binding missing');
  const q = (opts.q || '').trim().toLowerCase();
  const gradeId = (opts.gradeId || '').trim();
  const sort = opts.sort || 'score_desc';
  const now = Date.now();

  const where: string[] = [`u.role = 'student'`];
  const binds: unknown[] = [];
  if (gradeId) {
    where.push('u.grade_id = ?');
    binds.push(gradeId);
  }
  if (q) {
    where.push(
      `(lower(u.full_name) LIKE ? OR lower(u.identifier) LIKE ? OR lower(COALESCE(u.phone, '')) LIKE ? OR lower(COALESCE(g.name_ar, '')) LIKE ?)`
    );
    const like = `%${q}%`;
    binds.push(like, like, like, like);
  }

  const { results: studentRows } = await env.DB.prepare(
    `SELECT u.id, u.full_name, u.identifier, u.email, u.phone, u.status, u.grade_id,
            u.created_at, u.last_login_at,
            g.name_ar AS grade_name_ar, g.track_ar
     FROM users u
     LEFT JOIN grades g ON g.id = u.grade_id
     WHERE ${where.join(' AND ')}
     ORDER BY u.full_name ASC`
  )
    .bind(...binds)
    .all<Record<string, unknown>>();

  if (studentRows.length === 0) return [];

  // Latest session metrics per student
  const { results: sessionAggs } = await env.DB.prepare(
    `SELECT user_id,
            MAX(COALESCE(last_seen_at, created_at)) AS last_seen_at,
            MAX(logout_at) AS last_logout_at,
            MAX(CASE WHEN revoked_at IS NULL AND logout_at IS NULL AND expires_at > ? THEN 1 ELSE 0 END) AS has_active_session
     FROM sessions
     GROUP BY user_id`
  )
    .bind(new Date(now).toISOString())
    .all<{ user_id: string; last_seen_at: string | null; last_logout_at: string | null; has_active_session: number }>();
  const sessionMap = new Map(sessionAggs.map((s) => [s.user_id, s]));

  // Count assigned published exams per grade for this teacher
  const { results: gradeExamCounts } = await env.DB.prepare(
    `SELECT eg.grade_id, COUNT(DISTINCT e.id) AS cnt
     FROM exam_grades eg
     INNER JOIN exams e ON e.id = eg.exam_id
     WHERE e.teacher_id = ? AND e.status = 'published'
     GROUP BY eg.grade_id`
  )
    .bind(teacherId)
    .all<{ grade_id: string; cnt: number }>();
  const gradeExamCountMap = new Map(gradeExamCounts.map((r) => [r.grade_id, Number(r.cnt)]));

  // Attempt & answer aggregates for this teacher's exams
  const { results: attemptRows } = await env.DB.prepare(
    `SELECT a.id, a.exam_id, a.student_id, a.status, a.score_earned, a.score_total, a.percentage, a.passed,
            a.attempt_number, a.started_at, a.submitted_at, a.expires_at,
            (SELECT COUNT(*) FROM questions q WHERE q.exam_id = a.exam_id) AS total_questions,
            (SELECT COUNT(*) FROM attempt_answers aa WHERE aa.attempt_id = a.id AND TRIM(COALESCE(aa.answer_value, '')) != '') AS answered_count,
            (SELECT COUNT(*) FROM attempt_answers aa WHERE aa.attempt_id = a.id AND aa.is_correct = 1) AS correct_count,
            (SELECT COUNT(*) FROM attempt_answers aa WHERE aa.attempt_id = a.id AND aa.is_correct = 0 AND TRIM(COALESCE(aa.answer_value, '')) != '') AS wrong_count
     FROM attempts a
     INNER JOIN exams e ON e.id = a.exam_id
     WHERE e.teacher_id = ?
     ORDER BY a.started_at DESC`
  )
    .bind(teacherId)
    .all<RawAttemptStatsRow>();

  const attemptsByStudent = new Map<string, RawAttemptStatsRow[]>();
  for (const row of attemptRows) {
    const list = attemptsByStudent.get(row.student_id) ?? [];
    list.push(row);
    attemptsByStudent.set(row.student_id, list);
  }

  const output: StudentMonitoringRow[] = studentRows.map((u) => {
    const sid = String(u.id);
    const gid = u.grade_id ? String(u.grade_id) : null;
    const ses = sessionMap.get(sid);
    const list = attemptsByStudent.get(sid) ?? [];

    // Per-exam latest state for submitted/in_progress/expired counts
    const latestByExam = new Map<string, RawAttemptStatsRow>();
    for (const a of list) {
      if (!latestByExam.has(a.exam_id)) latestByExam.set(a.exam_id, a);
    }

    let submitted = 0;
    let inProgress = 0;
    let expired = 0;
    let earned = 0;
    let possible = 0;
    let pctSum = 0;
    let pctCount = 0;
    let passCount = 0;
    let decidedCount = 0;
    let totalCorrect = 0;
    let totalWrong = 0;
    let totalUnanswered = 0;

    for (const a of latestByExam.values()) {
      const effectiveStatus =
        a.status === 'in_progress' && (toMs(a.expires_at) ?? Infinity) <= now ? 'expired' : a.status;
      if (effectiveStatus === 'in_progress') {
        inProgress++;
      } else if (effectiveStatus === 'expired') {
        expired++;
      } else {
        submitted++;
      }
      if (effectiveStatus !== 'in_progress') {
        earned += Number(a.score_earned ?? 0);
        possible += Number(a.score_total ?? 0);
        pctSum += Number(a.percentage ?? 0);
        pctCount++;
        if (a.passed === 1) {
          passCount++;
          decidedCount++;
        } else if (a.passed === 0) {
          decidedCount++;
        }
        const totalQ = Number(a.total_questions ?? 0);
        const ans = Number(a.answered_count ?? 0);
        totalCorrect += Number(a.correct_count ?? 0);
        totalWrong += Number(a.wrong_count ?? 0);
        totalUnanswered += Math.max(0, totalQ - ans);
      }
    }

    return {
      id: sid,
      full_name: String(u.full_name),
      identifier: String(u.identifier),
      email: u.email ? String(u.email) : null,
      phone: u.phone ? String(u.phone) : null,
      status: String(u.status) as UserStatus,
      grade_id: gid,
      grade_name_ar: u.grade_name_ar ? String(u.grade_name_ar) : null,
      track_ar: u.track_ar ? String(u.track_ar) : null,
      created_at: String(u.created_at),
      last_login_at: u.last_login_at ? String(u.last_login_at) : null,
      last_seen_at: ses?.last_seen_at ?? null,
      last_logout_at: ses?.last_logout_at ?? null,
      has_active_session: Boolean(ses?.has_active_session),
      attempts_count: list.length,
      assigned_exams_count: gid ? gradeExamCountMap.get(gid) ?? 0 : 0,
      exams_submitted_count: submitted,
      exams_in_progress_count: inProgress,
      exams_expired_count: expired,
      total_score_earned: Math.round(earned * 100) / 100,
      total_score_possible: Math.round(possible * 100) / 100,
      average_percentage: pctCount > 0 ? Math.round((pctSum / pctCount) * 10) / 10 : null,
      pass_rate_percent: decidedCount > 0 ? Math.round((passCount / decidedCount) * 1000) / 10 : null,
      total_correct: totalCorrect,
      total_wrong: totalWrong,
      total_unanswered: totalUnanswered,
    };
  });

  output.sort((a, b) => {
    if (sort === 'score_asc') {
      return (a.average_percentage ?? -1) - (b.average_percentage ?? -1);
    }
    if (sort === 'name_asc') {
      return a.full_name.localeCompare(b.full_name, 'ar');
    }
    if (sort === 'last_login_desc') {
      return (toMs(b.last_login_at) ?? 0) - (toMs(a.last_login_at) ?? 0);
    }
    // default: score_desc
    return (b.average_percentage ?? -1) - (a.average_percentage ?? -1);
  });

  return output;
}

export async function buildStudentDetailedReport(
  env: GendyRuntimeEnv,
  teacherId: string,
  studentId: string
): Promise<StudentDetailedReport | null> {
  if (!env.DB) throw new Error('Database binding missing');
  const now = Date.now();

  const u = await env.DB.prepare(
    `SELECT u.id, u.full_name, u.identifier, u.email, u.phone, u.role, u.status, u.grade_id,
            u.teacher_notes, u.created_at, u.last_login_at,
            g.name_ar AS grade_name_ar, g.track_ar, g.stage_ar
     FROM users u
     LEFT JOIN grades g ON g.id = u.grade_id
     WHERE u.id = ? AND u.role = 'student'`
  )
    .bind(studentId)
    .first<Record<string, unknown>>();

  if (!u) return null;

  const { results: sessionRows } = await env.DB.prepare(
    `SELECT id, created_at, last_seen_at, logout_at, expires_at, revoked_at, user_agent, ip_hint
     FROM sessions
     WHERE user_id = ?
     ORDER BY created_at DESC
     LIMIT 100`
  )
    .bind(studentId)
    .all<{
      id: string;
      created_at: string;
      last_seen_at: string | null;
      logout_at: string | null;
      expires_at: string;
      revoked_at: string | null;
      user_agent: string | null;
      ip_hint: string | null;
    }>();

  const sessions: StudentSessionLogItem[] = sessionRows.map((s) => ({
    ...s,
    status: computeSessionStatus(s),
  }));

  const lastSeenAt =
    sessions.reduce<string | null>((acc, s) => {
      const candidate = s.last_seen_at || s.created_at;
      if (!acc) return candidate;
      return (toMs(candidate) ?? 0) > (toMs(acc) ?? 0) ? candidate : acc;
    }, null);
  const lastLogoutAt =
    sessions.reduce<string | null>((acc, s) => {
      if (!s.logout_at) return acc;
      if (!acc) return s.logout_at;
      return (toMs(s.logout_at) ?? 0) > (toMs(acc) ?? 0) ? s.logout_at : acc;
    }, null);
  const hasActiveSession = sessions.some((s) => s.status === 'active');

  const gradeId = u.grade_id ? String(u.grade_id) : null;
  const { results: assignedExamRows } = await env.DB.prepare(
    `SELECT DISTINCT e.id, e.title, e.subject, COALESCE(e.exam_kind, 'exam') AS exam_kind, e.status,
            e.duration_minutes, e.pass_percent,
            (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) AS total_questions,
            (SELECT COALESCE(SUM(q.points), 0) FROM questions q WHERE q.exam_id = e.id) AS total_points
     FROM exams e
     LEFT JOIN exam_grades eg ON eg.exam_id = e.id
     WHERE e.teacher_id = ?
       AND (
         (eg.grade_id = ? AND e.status = 'published')
         OR EXISTS (SELECT 1 FROM attempts a WHERE a.exam_id = e.id AND a.student_id = ?)
       )
     ORDER BY e.updated_at DESC`
  )
    .bind(teacherId, gradeId ?? '__none__', studentId)
    .all<Record<string, unknown>>();

  const { results: attemptRows } = await env.DB.prepare(
    `SELECT a.id, a.exam_id, e.title AS exam_title, e.subject AS exam_subject,
            COALESCE(e.exam_kind, 'exam') AS exam_kind,
            a.attempt_number, a.status, a.started_at, a.expires_at, a.submitted_at,
            a.score_earned, a.score_total, a.percentage, a.passed, a.needs_manual_grading,
            (SELECT COUNT(*) FROM questions q WHERE q.exam_id = a.exam_id) AS total_questions,
            (SELECT COUNT(*) FROM attempt_answers aa WHERE aa.attempt_id = a.id AND TRIM(COALESCE(aa.answer_value, '')) != '') AS answered_count,
            (SELECT COUNT(*) FROM attempt_answers aa WHERE aa.attempt_id = a.id AND aa.is_correct = 1) AS correct_count,
            (SELECT COUNT(*) FROM attempt_answers aa WHERE aa.attempt_id = a.id AND aa.is_correct = 0 AND TRIM(COALESCE(aa.answer_value, '')) != '') AS wrong_count
     FROM attempts a
     INNER JOIN exams e ON e.id = a.exam_id
     WHERE a.student_id = ? AND e.teacher_id = ?
     ORDER BY a.started_at DESC`
  )
    .bind(studentId, teacherId)
    .all<RawAttemptStatsRow>();

  const attempts: StudentMonitoringAttemptRow[] = attemptRows.map((a) => {
    const effectiveStatus: AttemptStatus =
      a.status === 'in_progress' && (toMs(a.expires_at) ?? Infinity) <= now ? 'expired' : a.status;
    const totalQ = Number(a.total_questions ?? 0);
    const ans = Number(a.answered_count ?? 0);
    return {
      id: a.id,
      exam_id: a.exam_id,
      exam_title: a.exam_title,
      exam_subject: a.exam_subject,
      exam_kind: (a.exam_kind === 'homework' ? 'homework' : 'exam') as ExamKind,
      attempt_number: Number(a.attempt_number),
      status: effectiveStatus,
      started_at: a.started_at,
      submitted_at: a.submitted_at,
      expires_at: a.expires_at,
      duration_seconds: computeDurationSeconds(a.started_at, a.submitted_at, a.expires_at, effectiveStatus),
      score_earned: Number(a.score_earned ?? 0),
      score_total: Number(a.score_total ?? 0),
      percentage: Number(a.percentage ?? 0),
      passed: a.passed === 1 ? true : a.passed === 0 ? false : null,
      needs_manual_grading: Boolean(a.needs_manual_grading),
      total_questions: totalQ,
      answered_count: ans,
      unanswered_count: Math.max(0, totalQ - ans),
      correct_count: Number(a.correct_count ?? 0),
      wrong_count: Number(a.wrong_count ?? 0),
    };
  });

  const attemptsByExam = new Map<string, StudentMonitoringAttemptRow[]>();
  for (const a of attempts) {
    const list = attemptsByExam.get(a.exam_id) ?? [];
    list.push(a);
    attemptsByExam.set(a.exam_id, list);
  }

  let submittedCount = 0;
  let inProgressCount = 0;
  let expiredCount = 0;
  let notStartedCount = 0;
  let pctSum = 0;
  let pctCount = 0;
  let passCount = 0;
  let decidedCount = 0;
  let totalCorrect = 0;
  let totalWrong = 0;
  let totalUnanswered = 0;

  const exams: StudentMonitoringExamRow[] = assignedExamRows.map((e) => {
    const eid = String(e.id);
    const list = attemptsByExam.get(eid) ?? [];
    const latest = list[0] ?? null;
    const state = normalizeExamState(latest?.status ?? null);

    if (state === 'not_started') notStartedCount++;
    else if (state === 'in_progress') inProgressCount++;
    else if (state === 'expired') expiredCount++;
    else submittedCount++;

    if (latest && state !== 'in_progress') {
      pctSum += latest.percentage;
      pctCount++;
      if (latest.passed === true) {
        passCount++;
        decidedCount++;
      } else if (latest.passed === false) {
        decidedCount++;
      }
      totalCorrect += latest.correct_count;
      totalWrong += latest.wrong_count;
      totalUnanswered += latest.unanswered_count;
    }

    const totalQ = Number(e.total_questions ?? 0);
    return {
      exam_id: eid,
      exam_title: String(e.title),
      exam_subject: String(e.subject),
      exam_kind: (e.exam_kind === 'homework' ? 'homework' : 'exam') as ExamKind,
      exam_status: String(e.status) as ExamStatus,
      duration_minutes: Number(e.duration_minutes ?? 30),
      pass_percent: Number(e.pass_percent ?? 50),
      total_questions: totalQ,
      exam_total_points: Number(e.total_points ?? 0),
      state,
      attempts_count: list.length,
      latest_attempt_id: latest?.id ?? null,
      latest_attempt_number: latest?.attempt_number ?? null,
      started_at: latest?.started_at ?? null,
      submitted_at: latest?.submitted_at ?? null,
      duration_seconds: latest?.duration_seconds ?? null,
      score_earned: latest ? latest.score_earned : null,
      score_total: latest ? latest.score_total : null,
      percentage: latest ? latest.percentage : null,
      passed: latest ? latest.passed : null,
      needs_manual_grading: latest ? latest.needs_manual_grading : false,
      answered_count: latest ? latest.answered_count : 0,
      unanswered_count: latest ? latest.unanswered_count : totalQ,
      correct_count: latest ? latest.correct_count : 0,
      wrong_count: latest ? latest.wrong_count : 0,
    };
  });

  return {
    student: {
      id: String(u.id),
      full_name: String(u.full_name),
      identifier: String(u.identifier),
      email: u.email ? String(u.email) : null,
      phone: u.phone ? String(u.phone) : null,
      role: 'student',
      status: String(u.status) as UserStatus,
      grade_id: gradeId,
      grade_name_ar: u.grade_name_ar ? String(u.grade_name_ar) : null,
      track_ar: u.track_ar ? String(u.track_ar) : null,
      stage_ar: u.stage_ar ? String(u.stage_ar) : null,
      teacher_notes: String(u.teacher_notes ?? ''),
      created_at: String(u.created_at),
      last_login_at: u.last_login_at ? String(u.last_login_at) : null,
      last_seen_at: lastSeenAt,
      last_logout_at: lastLogoutAt,
      has_active_session: hasActiveSession,
    },
    summary: {
      assigned_exams_count: exams.length,
      submitted_count: submittedCount,
      in_progress_count: inProgressCount,
      expired_count: expiredCount,
      not_started_count: notStartedCount,
      attempts_count: attempts.length,
      average_percentage: pctCount > 0 ? Math.round((pctSum / pctCount) * 10) / 10 : null,
      pass_rate_percent: decidedCount > 0 ? Math.round((passCount / decidedCount) * 1000) / 10 : null,
      total_correct: totalCorrect,
      total_wrong: totalWrong,
      total_unanswered: totalUnanswered,
    },
    sessions,
    exams,
    attempts,
    generated_at: new Date(now).toISOString(),
  };
}

export async function buildExamMonitoringReport(
  env: GendyRuntimeEnv,
  teacherId: string,
  examId: string
): Promise<ExamMonitoringReport | null> {
  if (!env.DB) throw new Error('Database binding missing');
  const now = Date.now();

  const exam = await env.DB.prepare(
    `SELECT e.id, e.title, e.subject, COALESCE(e.exam_kind, 'exam') AS exam_kind, e.status,
            e.duration_minutes, e.pass_percent, e.max_attempts,
            (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) AS total_questions,
            (SELECT COALESCE(SUM(q.points), 0) FROM questions q WHERE q.exam_id = e.id) AS total_points
     FROM exams e
     WHERE e.id = ? AND e.teacher_id = ?`
  )
    .bind(examId, teacherId)
    .first<Record<string, unknown>>();

  if (!exam) return null;

  const totalQuestions = Number(exam.total_questions ?? 0);

  // Include every student in target grade(s) AND any student who already has an attempt
  const { results: targetStudents } = await env.DB.prepare(
    `SELECT DISTINCT u.id, u.full_name, u.identifier, u.grade_id, g.name_ar AS grade_name_ar, u.last_login_at,
            (SELECT MAX(COALESCE(s.last_seen_at, s.created_at)) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at
     FROM users u
     LEFT JOIN grades g ON g.id = u.grade_id
     WHERE u.role = 'student'
       AND (
         u.grade_id IN (SELECT grade_id FROM exam_grades WHERE exam_id = ?)
         OR EXISTS (SELECT 1 FROM attempts a WHERE a.exam_id = ? AND a.student_id = u.id)
       )
     ORDER BY u.full_name ASC`
  )
    .bind(examId, examId)
    .all<Record<string, unknown>>();

  const { results: attemptRows } = await env.DB.prepare(
    `SELECT a.id, a.student_id, a.attempt_number, a.status, a.started_at, a.expires_at, a.submitted_at,
            a.score_earned, a.score_total, a.percentage, a.passed, a.needs_manual_grading,
            (SELECT COUNT(*) FROM attempt_answers aa WHERE aa.attempt_id = a.id AND TRIM(COALESCE(aa.answer_value, '')) != '') AS answered_count,
            (SELECT COUNT(*) FROM attempt_answers aa WHERE aa.attempt_id = a.id AND aa.is_correct = 1) AS correct_count,
            (SELECT COUNT(*) FROM attempt_answers aa WHERE aa.attempt_id = a.id AND aa.is_correct = 0 AND TRIM(COALESCE(aa.answer_value, '')) != '') AS wrong_count
     FROM attempts a
     WHERE a.exam_id = ?
     ORDER BY a.attempt_number DESC`
  )
    .bind(examId)
    .all<RawAttemptStatsRow>();

  const attemptsByStudent = new Map<string, RawAttemptStatsRow[]>();
  for (const a of attemptRows) {
    const list = attemptsByStudent.get(a.student_id) ?? [];
    list.push(a);
    attemptsByStudent.set(a.student_id, list);
  }

  let submittedCount = 0;
  let inProgressCount = 0;
  let expiredCount = 0;
  let notStartedCount = 0;
  let pctSum = 0;
  let pctCount = 0;
  let passCount = 0;
  let decidedCount = 0;
  let highest: number | null = null;
  let lowest: number | null = null;

  const students: ExamMonitoringStudentRow[] = targetStudents.map((s) => {
    const sid = String(s.id);
    const list = attemptsByStudent.get(sid) ?? [];
    const latest = list[0] ?? null;
    const effectiveStatus: AttemptStatus | null = latest
      ? latest.status === 'in_progress' && (toMs(latest.expires_at) ?? Infinity) <= now
        ? 'expired'
        : latest.status
      : null;
    const state = normalizeExamState(effectiveStatus);

    if (state === 'not_started') notStartedCount++;
    else if (state === 'in_progress') inProgressCount++;
    else if (state === 'expired') expiredCount++;
    else submittedCount++;

    const pct = latest ? Number(latest.percentage ?? 0) : null;
    const passed = latest ? (latest.passed === 1 ? true : latest.passed === 0 ? false : null) : null;

    if (latest && state !== 'in_progress' && pct !== null) {
      pctSum += pct;
      pctCount++;
      if (highest === null || pct > highest) highest = pct;
      if (lowest === null || pct < lowest) lowest = pct;
      if (passed === true) {
        passCount++;
        decidedCount++;
      } else if (passed === false) {
        decidedCount++;
      }
    }

    const ans = latest ? Number(latest.answered_count ?? 0) : 0;
    return {
      student_id: sid,
      full_name: String(s.full_name),
      identifier: String(s.identifier),
      grade_id: s.grade_id ? String(s.grade_id) : null,
      grade_name_ar: s.grade_name_ar ? String(s.grade_name_ar) : null,
      last_login_at: s.last_login_at ? String(s.last_login_at) : null,
      last_seen_at: s.last_seen_at ? String(s.last_seen_at) : null,
      state,
      attempts_count: list.length,
      latest_attempt_id: latest?.id ?? null,
      attempt_number: latest ? Number(latest.attempt_number) : null,
      started_at: latest?.started_at ?? null,
      submitted_at: latest?.submitted_at ?? null,
      duration_seconds: latest
        ? computeDurationSeconds(latest.started_at, latest.submitted_at, latest.expires_at, effectiveStatus)
        : null,
      score_earned: latest ? Number(latest.score_earned ?? 0) : null,
      score_total: latest ? Number(latest.score_total ?? 0) : null,
      percentage: pct,
      passed,
      needs_manual_grading: latest ? Boolean(latest.needs_manual_grading) : false,
      answered_count: ans,
      unanswered_count: Math.max(0, totalQuestions - ans),
      correct_count: latest ? Number(latest.correct_count ?? 0) : 0,
      wrong_count: latest ? Number(latest.wrong_count ?? 0) : 0,
      total_questions: totalQuestions,
    };
  });

  return {
    exam: {
      id: String(exam.id),
      title: String(exam.title),
      subject: String(exam.subject),
      exam_kind: (exam.exam_kind === 'homework' ? 'homework' : 'exam') as ExamKind,
      status: String(exam.status) as ExamStatus,
      duration_minutes: Number(exam.duration_minutes ?? 30),
      pass_percent: Number(exam.pass_percent ?? 50),
      max_attempts: Number(exam.max_attempts ?? 1),
      total_questions: totalQuestions,
      total_points: Number(exam.total_points ?? 0),
    },
    summary: {
      targeted_students: students.length,
      submitted_count: submittedCount,
      in_progress_count: inProgressCount,
      expired_count: expiredCount,
      not_started_count: notStartedCount,
      average_percentage: pctCount > 0 ? Math.round((pctSum / pctCount) * 10) / 10 : null,
      pass_rate_percent: decidedCount > 0 ? Math.round((passCount / decidedCount) * 1000) / 10 : null,
      highest_percentage: highest,
      lowest_percentage: lowest,
    },
    students,
    generated_at: new Date(now).toISOString(),
  };
}

export function buildMonitoringStudentsCsv(rows: StudentMonitoringRow[]): Response {
  const headers = [
    'اسم الطالب',
    'اسم المستخدم',
    'الصف الدراسي',
    'الحالة',
    'تاريخ التسجيل',
    'آخر تسجيل دخول',
    'آخر نشاط',
    'آخر تسجيل خروج صريح',
    'جلسة نشطة',
    'الامتحانات المقررة',
    'تم التسليم',
    'جارٍ الحل',
    'انتهى الوقت',
    'إجمالي المحاولات',
    'صحيح',
    'خطأ',
    'دون إجابة',
    'متوسط الدرجات %',
    'نسبة النجاح %',
  ];
  const lines = [headers.map(csvEscape).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.full_name,
        r.identifier,
        r.grade_name_ar ?? '',
        r.status === 'active' ? 'نشط' : 'معلق',
        r.created_at,
        r.last_login_at ?? '',
        r.last_seen_at ?? '',
        r.last_logout_at ?? '',
        r.has_active_session ? 'نعم' : 'لا',
        r.assigned_exams_count,
        r.exams_submitted_count,
        r.exams_in_progress_count,
        r.exams_expired_count,
        r.attempts_count,
        r.total_correct,
        r.total_wrong,
        r.total_unanswered,
        r.average_percentage ?? '',
        r.pass_rate_percent ?? '',
      ]
        .map(csvEscape)
        .join(',')
    );
  }
  return new Response('\uFEFF' + lines.join('\r\n'), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="gendy-students-monitoring.csv"',
      'Cache-Control': 'no-store',
    },
  });
}

export function buildStudentReportCsv(report: StudentDetailedReport): Response {
  const headers = [
    'الطالب',
    'الصف',
    'العنوان',
    'النوع',
    'المادة',
    'الحالة',
    'عدد المحاولات',
    'وقت الفتح والبدء',
    'وقت التسليم',
    'مدة الحل',
    'إجابات تم حلها',
    'دون إجابة',
    'صحيح',
    'خطأ',
    'الدرجة',
    'الدرجة الكلية',
    'النسبة %',
    'النتيجة',
  ];
  const lines = [headers.map(csvEscape).join(',')];
  for (const e of report.exams) {
    lines.push(
      [
        report.student.full_name,
        report.student.grade_name_ar ?? '',
        e.exam_title,
        e.exam_kind === 'homework' ? 'واجب' : 'امتحان',
        e.exam_subject,
        examStateLabelAr(e.state),
        e.attempts_count,
        e.started_at ?? '',
        e.submitted_at ?? '',
        formatDurationAr(e.duration_seconds),
        e.answered_count,
        e.unanswered_count,
        e.correct_count,
        e.wrong_count,
        e.score_earned ?? '',
        e.score_total ?? '',
        e.percentage ?? '',
        e.passed === true ? 'ناجح' : e.passed === false ? 'راسب' : '—',
      ]
        .map(csvEscape)
        .join(',')
    );
  }
  return new Response('\uFEFF' + lines.join('\r\n'), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="gendy-student-${report.student.id}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}

export function buildExamMonitoringCsv(report: ExamMonitoringReport): Response {
  const headers = [
    'اسم الطالب',
    'اسم المستخدم',
    'الصف الدراسي',
    'الحالة',
    'عدد المحاولات',
    'وقت الفتح والبدء',
    'وقت التسليم',
    'مدة الحل',
    'تمت إجابته',
    'دون إجابة',
    'صحيح',
    'خطأ',
    'الدرجة',
    'الدرجة النهائية',
    'النسبة %',
    'النتيجة',
    'آخر دخول للموقع',
    'آخر نشاط',
  ];
  const lines = [headers.map(csvEscape).join(',')];
  for (const s of report.students) {
    lines.push(
      [
        s.full_name,
        s.identifier,
        s.grade_name_ar ?? '',
        examStateLabelAr(s.state),
        s.attempts_count,
        s.started_at ?? '',
        s.submitted_at ?? '',
        formatDurationAr(s.duration_seconds),
        s.answered_count,
        s.unanswered_count,
        s.correct_count,
        s.wrong_count,
        s.score_earned ?? '',
        s.score_total ?? '',
        s.percentage ?? '',
        s.passed === true ? 'ناجح' : s.passed === false ? 'راسب' : '—',
        s.last_login_at ?? '',
        s.last_seen_at ?? '',
      ]
        .map(csvEscape)
        .join(',')
    );
  }
  return new Response('\uFEFF' + lines.join('\r\n'), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="gendy-exam-report-${report.exam.id}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}

export async function buildSafeDatabaseBackup(env: GendyRuntimeEnv): Promise<Record<string, unknown>> {
  if (!env.DB) throw new Error('Database binding missing');
  const [
    grades,
    users,
    sessions,
    exams,
    examGrades,
    questions,
    attempts,
    attemptAnswers,
    announcements,
    extraAttempts,
    extraRequests,
    auditLogs,
  ] = await Promise.all([
    env.DB.prepare(`SELECT * FROM grades`).all(),
    env.DB.prepare(
      `SELECT id, full_name, identifier, email, phone, role, status, grade_id, teacher_notes, created_at, updated_at, last_login_at FROM users`
    ).all(),
    env.DB.prepare(
      `SELECT id, user_id, user_agent, ip_hint, created_at, last_seen_at, logout_at, expires_at, revoked_at FROM sessions ORDER BY created_at DESC LIMIT 5000`
    ).all(),
    env.DB.prepare(`SELECT * FROM exams`).all(),
    env.DB.prepare(`SELECT * FROM exam_grades`).all(),
    env.DB.prepare(`SELECT * FROM questions`).all(),
    env.DB.prepare(`SELECT * FROM attempts`).all(),
    env.DB.prepare(`SELECT * FROM attempt_answers`).all(),
    env.DB.prepare(`SELECT * FROM announcements`).all(),
    env.DB.prepare(`SELECT * FROM student_extra_attempts`).all(),
    env.DB.prepare(`SELECT * FROM extra_attempt_requests`).all(),
    env.DB.prepare(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 5000`).all(),
  ]);

  return {
    exported_at: new Date().toISOString(),
    format: 'gendy-backup-v1',
    security_note: 'password_hash and session token_hash are intentionally excluded from JSON exports.',
    tables: {
      grades: grades.results,
      users: users.results,
      sessions: sessions.results,
      exams: exams.results,
      exam_grades: examGrades.results,
      questions: questions.results,
      attempts: attempts.results,
      attempt_answers: attemptAnswers.results,
      announcements: announcements.results,
      student_extra_attempts: extraAttempts.results,
      extra_attempt_requests: extraRequests.results,
      audit_logs: auditLogs.results,
    },
  };
}
