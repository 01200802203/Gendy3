import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Clock,
  Eye,
  FileSpreadsheet,
  RefreshCw,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  ExamMonitoringReport,
  ExamRecord,
  GradeItem,
  MonitoringExamState,
  StudentDetailedReport,
  StudentMonitoringRow,
  StudentSessionLogItem,
} from '../../shared/types.ts';
import { apiFetch, downloadAuthenticatedCsv } from '../lib/api.ts';

interface StudentMonitoringViewProps {
  grades: GradeItem[];
  exams: ExamRecord[];
  onInspectAttempt: (attemptId: string) => void;
  onNotify: (kind: 'ok' | 'err', text: string) => void;
  onDataChanged: () => void;
}

type MonitorMode = 'students' | 'student_detail' | 'exam_report';

function formatDt(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ar-EG');
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds < 0) return '—';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  if (mins >= 60) {
    return `${Math.floor(mins / 60)} س ${mins % 60} د`;
  }
  return `${mins} د ${secs} ث`;
}

function stateBadge(state: MonitoringExamState) {
  if (state === 'not_started') {
    return <span className="text-[#6C7F92] font-medium">لم يبدأ</span>;
  }
  if (state === 'in_progress') {
    return <span className="text-[#92560A] font-medium">جارٍ الحل</span>;
  }
  if (state === 'expired') {
    return <span className="text-[#A6292E] font-medium">انتهى الوقت</span>;
  }
  return <span className="text-[#116B45] font-medium">تم التسليم</span>;
}

function sessionStatusLabel(status: StudentSessionLogItem['status']) {
  if (status === 'active') return <span className="text-[#116B45] font-medium">جلسة نشطة</span>;
  if (status === 'logged_out') return <span className="text-[#4D6073]">تسجيل خروج صريح</span>;
  if (status === 'revoked') return <span className="text-[#A6292E]">أُلغيت</span>;
  return <span className="text-[#6C7F92]">منتهية الصلاحية</span>;
}

export function StudentMonitoringView({
  grades,
  exams,
  onInspectAttempt,
  onNotify,
  onDataChanged,
}: StudentMonitoringViewProps) {
  const [mode, setMode] = useState<MonitorMode>('students');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // All students state
  const [search, setSearch] = useState('');
  const [gradeFilter, setGradeFilter] = useState('');
  const [sort, setSort] = useState('score_desc');
  const [students, setStudents] = useState<StudentMonitoringRow[]>([]);

  // Student detail state
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [studentReport, setStudentReport] = useState<StudentDetailedReport | null>(null);

  // Exam report state
  const [selectedExamId, setSelectedExamId] = useState<string>(exams[0]?.id ?? '');
  const [examReport, setExamReport] = useState<ExamMonitoringReport | null>(null);

  // Create student modal
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newStudent, setNewStudent] = useState({
    full_name: '',
    identifier: '',
    password: '',
    grade_id: grades[0]?.id ?? '',
    phone: '',
    teacher_notes: '',
  });

  useEffect(() => {
    if (!selectedExamId && exams.length > 0) {
      setSelectedExamId(exams[0].id);
    }
  }, [exams, selectedExamId]);

  const loadStudents = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const qs = new URLSearchParams();
        if (search.trim()) qs.set('q', search.trim());
        if (gradeFilter) qs.set('grade_id', gradeFilter);
        qs.set('sort', sort);
        const res = await apiFetch<{ students: StudentMonitoringRow[]; generated_at: string }>(
          `/api/teacher/monitoring/students?${qs.toString()}`
        );
        setStudents(res.students);
        setLastUpdated(res.generated_at);
      } catch (err) {
        if (!silent) onNotify('err', err instanceof Error ? err.message : 'تعذر تحميل بيانات مراقبة الطلاب');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [search, gradeFilter, sort, onNotify]
  );

  const loadStudentDetail = useCallback(
    async (studentId: string, silent = false) => {
      if (!studentId) return;
      if (!silent) setLoading(true);
      try {
        const res = await apiFetch<{ report: StudentDetailedReport }>(
          `/api/teacher/monitoring/students/${studentId}`
        );
        setStudentReport(res.report);
        setLastUpdated(res.report.generated_at);
      } catch (err) {
        if (!silent) onNotify('err', err instanceof Error ? err.message : 'تعذر تحميل سجل الطالب');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [onNotify]
  );

  const loadExamReport = useCallback(
    async (examId: string, silent = false) => {
      if (!examId) {
        setExamReport(null);
        return;
      }
      if (!silent) setLoading(true);
      try {
        const res = await apiFetch<{ report: ExamMonitoringReport }>(
          `/api/teacher/monitoring/exams/${examId}`
        );
        setExamReport(res.report);
        setLastUpdated(res.report.generated_at);
      } catch (err) {
        if (!silent) onNotify('err', err instanceof Error ? err.message : 'تعذر تحميل تقرير الامتحان');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [onNotify]
  );

  const refreshActive = useCallback(
    (silent = false) => {
      if (mode === 'students') loadStudents(silent);
      else if (mode === 'student_detail') loadStudentDetail(selectedStudentId, silent);
      else loadExamReport(selectedExamId, silent);
    },
    [mode, loadStudents, loadStudentDetail, loadExamReport, selectedStudentId, selectedExamId]
  );

  useEffect(() => {
    refreshActive(false);
  }, [refreshActive]);

  // Visibility-aware auto-refresh every 30s (friendly to Cloudflare D1 free tier)
  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshActive(true);
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, refreshActive]);

  const openStudentRecord = (studentId: string) => {
    setSelectedStudentId(studentId);
    setMode('student_detail');
  };

  const handleCreateStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      await apiFetch('/api/teacher/students', {
        method: 'POST',
        body: JSON.stringify(newStudent),
      });
      onNotify('ok', `تم إنشاء حساب الطالب (${newStudent.full_name}) بنجاح`);
      setCreateOpen(false);
      setNewStudent({
        full_name: '',
        identifier: '',
        password: '',
        grade_id: grades[0]?.id ?? '',
        phone: '',
        teacher_notes: '',
      });
      loadStudents(false);
      onDataChanged();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'تعذر إنشاء حساب الطالب');
    } finally {
      setCreating(false);
    }
  };

  const exportStudentsCsv = async () => {
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('q', search.trim());
      if (gradeFilter) qs.set('grade_id', gradeFilter);
      qs.set('sort', sort);
      await downloadAuthenticatedCsv(
        `/api/teacher/monitoring/students/export-csv?${qs.toString()}`,
        'gendy-students-monitoring.csv'
      );
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'تعذر تصدير ملف Excel');
    }
  };

  // Summary KPIs for all students mode
  const activeSessionsCount = students.filter((s) => s.has_active_session).length;
  const studentsWithScore = students.filter((s) => s.average_percentage !== null);
  const avgAllStudents =
    studentsWithScore.length > 0
      ? Math.round(
          (studentsWithScore.reduce((acc, s) => acc + (s.average_percentage ?? 0), 0) /
            studentsWithScore.length) *
            10
        ) / 10
      : null;
  const studentsWithPassRate = students.filter((s) => s.pass_rate_percent !== null);
  const overallPassRate =
    studentsWithPassRate.length > 0
      ? Math.round(
          (studentsWithPassRate.reduce((acc, s) => acc + (s.pass_rate_percent ?? 0), 0) /
            studentsWithPassRate.length) *
            10
        ) / 10
      : null;

  return (
    <div className="space-y-6">
      {/* Header + Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#0F1F2E]">
            متابعة ومراقبة أداء الطلاب
          </h1>
          <p className="text-xs text-[#4D6073] mt-1">
            جميع الأوقات مسجَّلة مباشرةً من الخادم. يُسجَّل آخر نشاط وتاريخ انتهاء الجلسة بشكل منفصل عن تسجيل الخروج الصريح.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-[#DCE3EC] rounded-lg cursor-pointer text-[#4D6073]">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="accent-[#0C5E6B]"
            />
            <span>تحديث تلقائي (30 ث)</span>
          </label>
          <button
            type="button"
            onClick={() => refreshActive(false)}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-[#DCE3EC] rounded-lg hover:bg-[#F1F4F8] text-[#0F1F2E]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>تحديث الآن</span>
          </button>
          {lastUpdated && (
            <span className="inline-flex items-center gap-1 text-[#6C7F92] tabular-nums px-1">
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>آخر تحديث: {new Date(lastUpdated).toLocaleTimeString('ar-EG')}</span>
            </span>
          )}
        </div>
      </div>

      {/* Mode switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DCE3EC] pb-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMode('students')}
            className={`px-4 py-2 text-xs font-medium rounded-lg transition-colors ${
              mode === 'students' || mode === 'student_detail'
                ? 'bg-[#0C5E6B] text-white'
                : 'bg-white border border-[#DCE3EC] text-[#4D6073] hover:text-[#0F1F2E]'
            }`}
          >
            جميع الطلاب ونتائجهم
          </button>
          <button
            type="button"
            onClick={() => setMode('exam_report')}
            className={`px-4 py-2 text-xs font-medium rounded-lg transition-colors ${
              mode === 'exam_report'
                ? 'bg-[#0C5E6B] text-white'
                : 'bg-white border border-[#DCE3EC] text-[#4D6073] hover:text-[#0F1F2E]'
            }`}
          >
            تقرير تفصيلي لامتحان / واجب
          </button>
        </div>

        {mode === 'students' && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg"
            >
              <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>إنشاء حساب طالب</span>
            </button>
            <button
              type="button"
              onClick={exportStudentsCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-[#DCE3EC] hover:bg-[#F1F4F8] rounded-lg"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
              <span>تصدير Excel (CSV)</span>
            </button>
          </div>
        )}
      </div>

      {/* MODE 1: ALL STUDENTS & RESULTS */}
      {mode === 'students' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-[#DCE3EC] rounded-xl">
            <div className="p-4">
              <div className="text-xs text-[#4D6073]">عدد الطلاب المطابقين</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums">{students.length}</div>
            </div>
            <div className="p-4 border-r border-[#DCE3EC]">
              <div className="text-xs text-[#4D6073]">جلسات نشطة الآن</div>
              <div className="mt-1 font-mono text-xl font-bold text-[#116B45] tabular-nums">{activeSessionsCount}</div>
            </div>
            <div className="p-4 border-t border-[#DCE3EC] lg:border-t-0 lg:border-r">
              <div className="text-xs text-[#4D6073]">متوسط درجات الطلاب</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums">
                {avgAllStudents !== null ? `${avgAllStudents}%` : '—'}
              </div>
            </div>
            <div className="p-4 border-t border-r border-[#DCE3EC] lg:border-t-0">
              <div className="text-xs text-[#4D6073]">متوسط نسبة النجاح</div>
              <div className="mt-1 font-mono text-xl font-bold text-[#0C5E6B] tabular-nums">
                {overallPassRate !== null ? `${overallPassRate}%` : '—'}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث باسم الطالب أو رقم الهاتف أو الصف..."
              className="h-10 px-3 rounded-lg border border-[#DCE3EC] bg-white text-sm flex-1 min-w-[220px]"
            />
            <select
              value={gradeFilter}
              onChange={(e) => setGradeFilter(e.target.value)}
              className="h-10 px-3 rounded-lg border border-[#DCE3EC] bg-white text-sm"
            >
              <option value="">جميع الصفوف</option>
              {grades.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name_ar}
                </option>
              ))}
            </select>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              className="h-10 px-3 rounded-lg border border-[#DCE3EC] bg-white text-sm"
            >
              <option value="score_desc">الترتيب: الأعلى درجة</option>
              <option value="score_asc">الترتيب: الأقل درجة</option>
              <option value="name_asc">الترتيب: الاسم (أ - ي)</option>
              <option value="last_login_desc">الترتيب: الأحدث دخولًا</option>
            </select>
          </div>

          <div className="bg-white border border-[#DCE3EC] rounded-xl overflow-x-auto">
            {students.length === 0 ? (
              <div className="p-10 text-center text-sm text-[#4D6073]">
                لا يوجد طلاب مطابقون للبحث حاليًا.
              </div>
            ) : (
              <table className="w-full text-xs text-right">
                <thead className="bg-[#F8F9FB] border-b border-[#DCE3EC] text-[#4D6073]">
                  <tr>
                    <th className="py-3 px-3 font-medium">الطالب</th>
                    <th className="py-3 px-3 font-medium">الصف</th>
                    <th className="py-3 px-3 font-medium">آخر دخول / آخر نشاط</th>
                    <th className="py-3 px-3 font-medium">آخر خروج صريح</th>
                    <th className="py-3 px-3 font-medium">الامتحانات</th>
                    <th className="py-3 px-3 font-medium">الإجابات (صح/خطأ/فارغ)</th>
                    <th className="py-3 px-3 font-medium">المتوسط</th>
                    <th className="py-3 px-3 font-medium">نسبة النجاح</th>
                    <th className="py-3 px-3 font-medium">التفاصيل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCE3EC]">
                  {students.map((s) => (
                    <tr key={s.id} className="hover:bg-[#F8F9FB]">
                      <td className="py-3 px-3">
                        <div className="font-semibold text-[#0F1F2E]">{s.full_name}</div>
                        <div className="text-[#6C7F92] font-mono" dir="ltr">
                          {s.identifier}
                        </div>
                        <div className="mt-0.5 text-[11px]">
                          {s.has_active_session ? (
                            <span className="text-[#116B45]">جلسة نشطة</span>
                          ) : (
                            <span className="text-[#6C7F92]">لا توجد جلسة نشطة</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-[#4D6073]">{s.grade_name_ar || '—'}</td>
                      <td className="py-3 px-3 text-[#4D6073] whitespace-nowrap tabular-nums">
                        <div>دخول: {formatDt(s.last_login_at)}</div>
                        <div className="text-[#6C7F92]">نشاط: {formatDt(s.last_seen_at)}</div>
                      </td>
                      <td className="py-3 px-3 text-[#4D6073] whitespace-nowrap tabular-nums">
                        {formatDt(s.last_logout_at)}
                      </td>
                      <td className="py-3 px-3 tabular-nums whitespace-nowrap">
                        <div>سلّم: {s.exams_submitted_count} / {s.assigned_exams_count}</div>
                        <div className="text-[#6C7F92]">
                          جارٍ: {s.exams_in_progress_count} · منتهٍ: {s.exams_expired_count} · محاولات: {s.attempts_count}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                        <span className="text-[#116B45]">{s.total_correct}</span>
                        {' / '}
                        <span className="text-[#A6292E]">{s.total_wrong}</span>
                        {' / '}
                        <span className="text-[#6C7F92]">{s.total_unanswered}</span>
                      </td>
                      <td className="py-3 px-3 font-mono font-semibold tabular-nums whitespace-nowrap">
                        {s.average_percentage !== null ? `${s.average_percentage}%` : '—'}
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                        {s.pass_rate_percent !== null ? `${s.pass_rate_percent}%` : '—'}
                      </td>
                      <td className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => openStudentRecord(s.id)}
                          className="inline-flex items-center gap-1 font-medium text-[#0C5E6B] hover:underline whitespace-nowrap"
                        >
                          <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>فتح السجل</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* MODE 2: DEDICATED STUDENT RECORD PAGE */}
      {mode === 'student_detail' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setMode('students')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0C5E6B] hover:underline"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
              <span>العودة إلى قائمة جميع الطلاب</span>
            </button>

            {studentReport && (
              <button
                type="button"
                onClick={() =>
                  downloadAuthenticatedCsv(
                    `/api/teacher/monitoring/students/${studentReport.student.id}/export-csv`,
                    `gendy-student-${studentReport.student.id}.csv`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-[#DCE3EC] hover:bg-[#F1F4F8] rounded-lg"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
                <span>تصدير تقرير الطالب (Excel)</span>
              </button>
            )}
          </div>

          {!studentReport ? (
            <div className="p-10 text-center bg-white border border-[#DCE3EC] rounded-xl text-sm text-[#4D6073]">
              جارٍ تحميل سجل الطالب...
            </div>
          ) : (
            <>
              <div className="bg-white border border-[#DCE3EC] rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#0F1F2E]">
                      {studentReport.student.full_name}
                    </h2>
                    <p className="text-xs text-[#4D6073] mt-0.5">
                      {studentReport.student.grade_name_ar || 'بدون صف'} ·{' '}
                      <span className="font-mono" dir="ltr">{studentReport.student.identifier}</span>
                    </p>
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      studentReport.student.has_active_session ? 'text-[#116B45]' : 'text-[#6C7F92]'
                    }`}
                  >
                    {studentReport.student.has_active_session ? 'لديه جلسة نشطة على الخادم' : 'لا توجد جلسة نشطة حاليًا'}
                  </span>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-[#DCE3EC] text-xs">
                  <div>
                    <div className="text-[#6C7F92]">تاريخ التسجيل</div>
                    <div className="font-medium tabular-nums mt-0.5">{formatDt(studentReport.student.created_at)}</div>
                  </div>
                  <div>
                    <div className="text-[#6C7F92]">آخر تسجيل دخول</div>
                    <div className="font-medium tabular-nums mt-0.5">{formatDt(studentReport.student.last_login_at)}</div>
                  </div>
                  <div>
                    <div className="text-[#6C7F92]">آخر نشاط مسجّل</div>
                    <div className="font-medium tabular-nums mt-0.5">{formatDt(studentReport.student.last_seen_at)}</div>
                  </div>
                  <div>
                    <div className="text-[#6C7F92]">آخر تسجيل خروج صريح</div>
                    <div className="font-medium tabular-nums mt-0.5">{formatDt(studentReport.student.last_logout_at)}</div>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-3 border-t border-[#DCE3EC] text-xs">
                  <div>
                    <div className="text-[#6C7F92]">متوسط الدرجات</div>
                    <div className="font-mono text-base font-bold mt-0.5 tabular-nums">
                      {studentReport.summary.average_percentage !== null ? `${studentReport.summary.average_percentage}%` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#6C7F92]">نسبة النجاح</div>
                    <div className="font-mono text-base font-bold text-[#0C5E6B] mt-0.5 tabular-nums">
                      {studentReport.summary.pass_rate_percent !== null ? `${studentReport.summary.pass_rate_percent}%` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#6C7F92]">إجابات صحيحة</div>
                    <div className="font-mono text-base font-bold text-[#116B45] mt-0.5 tabular-nums">
                      {studentReport.summary.total_correct}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#6C7F92]">إجابات خاطئة</div>
                    <div className="font-mono text-base font-bold text-[#A6292E] mt-0.5 tabular-nums">
                      {studentReport.summary.total_wrong}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#6C7F92]">أسئلة دون إجابة</div>
                    <div className="font-mono text-base font-bold text-[#6C7F92] mt-0.5 tabular-nums">
                      {studentReport.summary.total_unanswered}
                    </div>
                  </div>
                </div>
              </div>

              {/* Exams & Homework progress */}
              <section className="bg-white border border-[#DCE3EC] rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#DCE3EC]">
                  <h3 className="text-sm font-semibold text-[#0F1F2E]">
                    الامتحانات والواجبات الخاصة بالطالب ({studentReport.exams.length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  {studentReport.exams.length === 0 ? (
                    <div className="p-8 text-center text-xs text-[#4D6073]">لا توجد امتحانات أو واجبات مقررة لهذا الصف بعد.</div>
                  ) : (
                    <table className="w-full text-xs text-right">
                      <thead className="bg-[#F8F9FB] border-b border-[#DCE3EC] text-[#4D6073]">
                        <tr>
                          <th className="py-2.5 px-3 font-medium">العنوان / النوع</th>
                          <th className="py-2.5 px-3 font-medium">الحالة</th>
                          <th className="py-2.5 px-3 font-medium">المحاولات</th>
                          <th className="py-2.5 px-3 font-medium">وقت البدء</th>
                          <th className="py-2.5 px-3 font-medium">وقت التسليم</th>
                          <th className="py-2.5 px-3 font-medium">مدة الحل</th>
                          <th className="py-2.5 px-3 font-medium">صح/خطأ/فارغ</th>
                          <th className="py-2.5 px-3 font-medium">الدرجة / النسبة</th>
                          <th className="py-2.5 px-3 font-medium">الإجابات</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#DCE3EC]">
                        {studentReport.exams.map((ex) => (
                          <tr key={ex.exam_id} className="hover:bg-[#F8F9FB]">
                            <td className="py-2.5 px-3">
                              <div className="font-medium text-[#0F1F2E]">{ex.exam_title}</div>
                              <div className="text-[#6C7F92]">
                                {ex.exam_kind === 'homework' ? 'واجب' : 'امتحان'} · {ex.exam_subject}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">{stateBadge(ex.state)}</td>
                            <td className="py-2.5 px-3 font-mono tabular-nums">{ex.attempts_count}</td>
                            <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-[#4D6073]">
                              {formatDt(ex.started_at)}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-[#4D6073]">
                              {formatDt(ex.submitted_at)}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                              {formatDuration(ex.duration_seconds)}
                            </td>
                            <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                              <span className="text-[#116B45]">{ex.correct_count}</span>
                              {' / '}
                              <span className="text-[#A6292E]">{ex.wrong_count}</span>
                              {' / '}
                              <span className="text-[#6C7F92]">{ex.unanswered_count}</span>
                            </td>
                            <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                              {ex.score_earned !== null && ex.score_total !== null
                                ? `${ex.score_earned} / ${ex.score_total} (${ex.percentage}%)`
                                : '—'}
                            </td>
                            <td className="py-2.5 px-3">
                              {ex.latest_attempt_id ? (
                                <button
                                  type="button"
                                  onClick={() => onInspectAttempt(ex.latest_attempt_id!)}
                                  className="text-[#0C5E6B] font-medium hover:underline whitespace-nowrap"
                                >
                                  عرض الإجابات
                                </button>
                              ) : (
                                <span className="text-[#6C7F92]">—</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>

              {/* Server sessions log */}
              <section className="bg-white border border-[#DCE3EC] rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#DCE3EC]">
                  <h3 className="text-sm font-semibold text-[#0F1F2E]">
                    سجل جلسات الدخول والخروج من الخادم ({studentReport.sessions.length})
                  </h3>
                  <p className="text-[11px] text-[#6C7F92] mt-0.5">
                    إغلاق المتصفح لا يُسجَّل كخروج مؤكد؛ يُعرض آخر نشاط مسجَّل وتاريخ انتهاء الجلسة بشكل مستقل عن الخروج الصريح.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  {studentReport.sessions.length === 0 ? (
                    <div className="p-8 text-center text-xs text-[#4D6073]">لا توجد جلسات مسجلة بعد.</div>
                  ) : (
                    <table className="w-full text-xs text-right">
                      <thead className="bg-[#F8F9FB] border-b border-[#DCE3EC] text-[#4D6073]">
                        <tr>
                          <th className="py-2.5 px-3 font-medium">تسجيل الدخول</th>
                          <th className="py-2.5 px-3 font-medium">آخر نشاط</th>
                          <th className="py-2.5 px-3 font-medium">تسجيل الخروج الصريح</th>
                          <th className="py-2.5 px-3 font-medium">انتهاء الجلسة</th>
                          <th className="py-2.5 px-3 font-medium">الحالة</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#DCE3EC]">
                        {studentReport.sessions.map((ses) => (
                          <tr key={ses.id} className="hover:bg-[#F8F9FB]">
                            <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">{formatDt(ses.created_at)}</td>
                            <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-[#4D6073]">
                              {formatDt(ses.last_seen_at)}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-[#4D6073]">
                              {formatDt(ses.logout_at)}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-[#6C7F92]">
                              {formatDt(ses.expires_at)}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">{sessionStatusLabel(ses.status)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {/* MODE 3: DETAILED EXAM REPORT */}
      {mode === 'exam_report' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <select
              value={selectedExamId}
              onChange={(e) => setSelectedExamId(e.target.value)}
              className="h-10 px-3 rounded-lg border border-[#DCE3EC] bg-white text-sm min-w-[260px]"
            >
              <option value="">اختر امتحانًا أو واجبًا...</option>
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  [{ex.exam_kind === 'homework' ? 'واجب' : 'امتحان'}] {ex.title}
                </option>
              ))}
            </select>

            {examReport && (
              <button
                type="button"
                onClick={() =>
                  downloadAuthenticatedCsv(
                    `/api/teacher/monitoring/exams/${examReport.exam.id}/export-csv`,
                    `gendy-exam-report-${examReport.exam.id}.csv`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-[#DCE3EC] hover:bg-[#F1F4F8] rounded-lg"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
                <span>تصدير تقرير الامتحان (Excel)</span>
              </button>
            )}
          </div>

          {!examReport ? (
            <div className="p-10 text-center bg-white border border-[#DCE3EC] rounded-xl text-sm text-[#4D6073]">
              اختر امتحانًا أو واجبًا لعرض التقرير التفصيلي لجميع الطلاب المستهدفين.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 bg-white border border-[#DCE3EC] rounded-xl text-center">
                <div className="p-3.5">
                  <div className="text-[11px] text-[#6C7F92]">المستهدفون</div>
                  <div className="font-mono text-lg font-bold tabular-nums">{examReport.summary.targeted_students}</div>
                </div>
                <div className="p-3.5 border-r border-[#DCE3EC]">
                  <div className="text-[11px] text-[#6C7F92]">تم التسليم</div>
                  <div className="font-mono text-lg font-bold text-[#116B45] tabular-nums">
                    {examReport.summary.submitted_count}
                  </div>
                </div>
                <div className="p-3.5 border-r border-[#DCE3EC]">
                  <div className="text-[11px] text-[#6C7F92]">جارٍ الحل</div>
                  <div className="font-mono text-lg font-bold text-[#92560A] tabular-nums">
                    {examReport.summary.in_progress_count}
                  </div>
                </div>
                <div className="p-3.5 border-r border-[#DCE3EC]">
                  <div className="text-[11px] text-[#6C7F92]">انتهى الوقت</div>
                  <div className="font-mono text-lg font-bold text-[#A6292E] tabular-nums">
                    {examReport.summary.expired_count}
                  </div>
                </div>
                <div className="p-3.5 border-r border-[#DCE3EC]">
                  <div className="text-[11px] text-[#6C7F92]">لم يبدأ</div>
                  <div className="font-mono text-lg font-bold text-[#6C7F92] tabular-nums">
                    {examReport.summary.not_started_count}
                  </div>
                </div>
                <div className="p-3.5 border-r border-[#DCE3EC]">
                  <div className="text-[11px] text-[#6C7F92]">المتوسط / النجاح</div>
                  <div className="font-mono text-sm font-bold text-[#0C5E6B] tabular-nums mt-1">
                    {examReport.summary.average_percentage !== null ? `${examReport.summary.average_percentage}%` : '—'}
                    {' · '}
                    {examReport.summary.pass_rate_percent !== null ? `${examReport.summary.pass_rate_percent}%` : '—'}
                  </div>
                </div>
              </div>

              <div className="bg-white border border-[#DCE3EC] rounded-xl overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-[#F8F9FB] border-b border-[#DCE3EC] text-[#4D6073]">
                    <tr>
                      <th className="py-3 px-3 font-medium">الطالب / الصف</th>
                      <th className="py-3 px-3 font-medium">الحالة</th>
                      <th className="py-3 px-3 font-medium">المحاولات</th>
                      <th className="py-3 px-3 font-medium">وقت البدء</th>
                      <th className="py-3 px-3 font-medium">وقت التسليم</th>
                      <th className="py-3 px-3 font-medium">مدة الحل</th>
                      <th className="py-3 px-3 font-medium">مُجاب / فارغ</th>
                      <th className="py-3 px-3 font-medium">صح / خطأ</th>
                      <th className="py-3 px-3 font-medium">الدرجة</th>
                      <th className="py-3 px-3 font-medium">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE3EC]">
                    {examReport.students.map((st) => (
                      <tr key={st.student_id} className="hover:bg-[#F8F9FB]">
                        <td className="py-3 px-3">
                          <div className="font-semibold text-[#0F1F2E]">{st.full_name}</div>
                          <div className="text-[#6C7F92]">{st.grade_name_ar || '—'}</div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">{stateBadge(st.state)}</td>
                        <td className="py-3 px-3 font-mono tabular-nums">{st.attempts_count}</td>
                        <td className="py-3 px-3 whitespace-nowrap tabular-nums text-[#4D6073]">
                          {formatDt(st.started_at)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap tabular-nums text-[#4D6073]">
                          {formatDt(st.submitted_at)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap tabular-nums">
                          {formatDuration(st.duration_seconds)}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                          {st.answered_count} / {st.unanswered_count}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                          <span className="text-[#116B45]">{st.correct_count}</span>
                          {' / '}
                          <span className="text-[#A6292E]">{st.wrong_count}</span>
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                          {st.score_earned !== null && st.score_total !== null
                            ? `${st.score_earned} / ${st.score_total} (${st.percentage}%)`
                            : '—'}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            {st.latest_attempt_id && (
                              <button
                                type="button"
                                onClick={() => onInspectAttempt(st.latest_attempt_id!)}
                                className="text-[#0C5E6B] font-medium hover:underline"
                              >
                                الإجابات
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openStudentRecord(st.student_id)}
                              className="text-[#4D6073] hover:text-[#0F1F2E] hover:underline"
                            >
                              السجل
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Teacher Creates Student Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1F2E]/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleCreateStudent}
            className="w-full max-w-md bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-[#0F1F2E]">إنشاء حساب طالب جديد</h2>
              <button type="button" onClick={() => setCreateOpen(false)} aria-label="إغلاق">
                <X className="w-5 h-5 text-[#4D6073]" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#4D6073] mb-1">اسم الطالب الكامل</label>
              <input
                type="text"
                required
                minLength={2}
                value={newStudent.full_name}
                onChange={(e) => setNewStudent((p) => ({ ...p, full_name: e.target.value }))}
                className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#4D6073] mb-1">اسم المستخدم أو رقم الهاتف</label>
              <input
                type="text"
                required
                minLength={3}
                dir="ltr"
                value={newStudent.identifier}
                onChange={(e) => setNewStudent((p) => ({ ...p, identifier: e.target.value }))}
                className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#4D6073] mb-1">كلمة المرور (8 أحرف على الأقل)</label>
              <input
                type="password"
                required
                minLength={8}
                dir="ltr"
                value={newStudent.password}
                onChange={(e) => setNewStudent((p) => ({ ...p, password: e.target.value }))}
                className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#4D6073] mb-1">الصف الدراسي</label>
              <select
                required
                value={newStudent.grade_id}
                onChange={(e) => setNewStudent((p) => ({ ...p, grade_id: e.target.value }))}
                className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
              >
                {grades.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name_ar}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-4 py-2 text-xs text-[#4D6073] border border-[#DCE3EC] rounded-lg"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-5 py-2 text-xs font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg disabled:opacity-60"
              >
                {creating ? 'جارٍ الإنشاء...' : 'إنشاء الحساب'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
