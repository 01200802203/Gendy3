import { useCallback, useEffect, useState } from 'react';
import {
  Award,
  BookOpen,
  Clock,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Play,
  X,
} from 'lucide-react';
import type {
  AnnouncementItem,
  AttemptDetail,
  StudentExamSummary,
  UserProfile,
} from '../../shared/types.ts';
import { apiFetch } from '../lib/api.ts';

type StudentTab = 'overview' | 'exams' | 'results' | 'profile';

interface StudentAttemptRow {
  id: string;
  exam_id: string;
  exam_title: string;
  exam_subject: string;
  attempt_number: number;
  status: string;
  results_visible: boolean;
  score_earned: number | null;
  score_total: number;
  percentage: number | null;
  passed: boolean | null;
  needs_manual_grading: boolean;
  started_at: string;
  submitted_at: string | null;
}

interface StudentDashboardProps {
  user: UserProfile;
  onStartAttempt: (attempt: AttemptDetail) => void;
  onOpenResult: (attempt: AttemptDetail) => void;
  onLogout: () => void;
}

export function StudentDashboard({
  user,
  onStartAttempt,
  onOpenResult,
  onLogout,
}: StudentDashboardProps) {
  const [tab, setTab] = useState<StudentTab>('overview');
  const [mobileMenu, setMobileMenu] = useState(false);

  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
  const [stats, setStats] = useState<{ attempts_total: number; graded_count: number; avg_percentage: number | null }>({
    attempts_total: 0,
    graded_count: 0,
    avg_percentage: null,
  });
  const [exams, setExams] = useState<StudentExamSummary[]>([]);
  const [attempts, setAttempts] = useState<StudentAttemptRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Password reset request
  const [resetReason, setResetReason] = useState('');
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);

  // Extra attempt request
  const [extraModalExam, setExtraModalExam] = useState<StudentExamSummary | null>(null);
  const [extraReason, setExtraReason] = useState('');
  const [extraBusy, setExtraBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, ex, at] = await Promise.all([
        apiFetch<{
          announcements: AnnouncementItem[];
          attempts_total: number;
          graded_count: number;
          avg_percentage: number | null;
        }>('/api/student/overview'),
        apiFetch<{ exams: StudentExamSummary[] }>('/api/student/exams'),
        apiFetch<{ attempts: StudentAttemptRow[] }>('/api/student/attempts'),
      ]);
      setAnnouncements(ov.announcements);
      setStats({
        attempts_total: ov.attempts_total,
        graded_count: ov.graded_count,
        avg_percentage: ov.avg_percentage,
      });
      setExams(ex.exams);
      setAttempts(at.attempts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل البيانات');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleStartExam = async (examId: string) => {
    setError(null);
    try {
      const res = await apiFetch<{ attempt: AttemptDetail }>(`/api/student/exams/${examId}/start`, {
        method: 'POST',
      });
      onStartAttempt(res.attempt);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر بدء الامتحان');
    }
  };

  const handleViewResult = async (attemptId: string) => {
    setError(null);
    try {
      const res = await apiFetch<{ attempt: AttemptDetail }>(`/api/student/attempts/${attemptId}`);
      if (res.attempt.status === 'in_progress') {
        onStartAttempt(res.attempt);
      } else {
        onOpenResult(res.attempt);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر فتح المحاولة');
    }
  };

  const handleRequestExtraAttempt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extraModalExam) return;
    setExtraBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ message: string }>(`/api/student/exams/${extraModalExam.id}/request-extra-attempt`, {
        method: 'POST',
        body: JSON.stringify({ reason: extraReason }),
      });
      setNotice(res.message);
      setExtraModalExam(null);
      setExtraReason('');
      loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال طلب المحاولة الإضافية');
    } finally {
      setExtraBusy(false);
    }
  };

  const handleRequestPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetBusy(true);
    setResetMsg(null);
    setError(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/password-requests', {
        method: 'POST',
        body: JSON.stringify({ identifier: user.identifier, reason: resetReason }),
      });
      setResetMsg(res.message);
      setResetReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال الطلب');
    } finally {
      setResetBusy(false);
    }
  };

  const navItems: Array<{ key: StudentTab; label: string; icon: React.ReactNode }> = [
    { key: 'overview', label: 'لوحتي', icon: <LayoutDashboard className="w-4 h-4" /> },
    { key: 'exams', label: 'الامتحانات المتاحة', icon: <BookOpen className="w-4 h-4" /> },
    { key: 'results', label: 'نتائجي ومحاولاتي', icon: <Award className="w-4 h-4" /> },
    { key: 'profile', label: 'حسابي وكلمة المرور', icon: <KeyRound className="w-4 h-4" /> },
  ];

  const availableExamsCount = exams.filter((e) => e.is_open_now && (e.attempts_remaining > 0 || e.in_progress_attempt_id)).length;

  return (
    <div className="min-h-screen bg-[#F8F9FB] text-[#0F1F2E] flex">
      {/* Desktop Sidebar (RTL Right) */}
      <aside className="hidden lg:flex flex-col w-64 shrink-0 bg-white border-l border-[#DCE3EC] sticky top-0 h-screen">
        <div className="h-16 px-6 flex items-center border-b border-[#DCE3EC]">
          <span className="font-display text-xl font-bold text-[#0F1F2E]">الجندي</span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                tab === item.key
                  ? 'bg-[#EAF3F5] text-[#0C5E6B]'
                  : 'text-[#4D6073] hover:text-[#0F1F2E] hover:bg-[#F1F4F8]'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="p-4 border-t border-[#DCE3EC] space-y-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#0F1F2E] truncate">{user.full_name}</div>
            <div className="text-xs text-[#4D6073] truncate">{user.grade_name_ar || 'طالب'}</div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-[#4D6073] border border-[#DCE3EC] rounded-lg hover:text-[#A6292E] hover:border-[#E5B8BE] transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>تسجيل الخروج</span>
          </button>
        </div>
      </aside>

      {/* Mobile drawer */}
      {mobileMenu && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-64 bg-white h-full border-l border-[#DCE3EC] flex flex-col">
            <div className="h-16 px-5 flex items-center justify-between border-b border-[#DCE3EC]">
              <span className="font-display text-lg font-bold">الجندي</span>
              <button type="button" onClick={() => setMobileMenu(false)} aria-label="إغلاق">
                <X className="w-5 h-5 text-[#4D6073]" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setTab(item.key);
                    setMobileMenu(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium ${
                    tab === item.key ? 'bg-[#EAF3F5] text-[#0C5E6B]' : 'text-[#4D6073]'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
            <div className="p-4 border-t border-[#DCE3EC]">
              <button
                type="button"
                onClick={onLogout}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-[#A6292E] border border-[#E5B8BE] rounded-lg"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>تسجيل الخروج</span>
              </button>
            </div>
          </div>
          <div className="flex-1 bg-[#0F1F2E]/40" onClick={() => setMobileMenu(false)} />
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 bg-white border-b border-[#DCE3EC] h-16 px-4 sm:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenu(true)}
              aria-label="القائمة"
              className="lg:hidden p-2 rounded-lg text-[#4D6073] hover:bg-[#F1F4F8]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[#0F1F2E] truncate">
                {navItems.find((n) => n.key === tab)?.label}
              </div>
              <div className="text-xs text-[#4D6073] truncate">
                {user.track_ar ? `${user.track_ar} · ` : ''}
                {user.grade_name_ar || 'طالب'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={loadData}
            className="px-3 py-1.5 text-xs font-medium text-[#4D6073] border border-[#DCE3EC] rounded-lg hover:bg-[#F1F4F8] whitespace-nowrap"
          >
            تحديث
          </button>
        </header>

        <main className="p-4 sm:p-8 max-w-6xl w-full mx-auto space-y-6">
          {error && (
            <div className="p-3 rounded-lg bg-[#FBECEE] border border-[#E5B8BE] text-xs text-[#A6292E]">
              {error}
            </div>
          )}
          {notice && (
            <div className="p-3 rounded-lg bg-[#EAF5F0] border border-[#B7DEC9] text-xs text-[#116B45]">
              {notice}
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {[1, 2, 3].map((k) => (
                <div key={k} className="h-24 rounded-xl bg-white border border-[#DCE3EC] animate-pulse" />
              ))}
            </div>
          ) : (
            <>
              {tab === 'overview' && (
                <div className="space-y-6">
                  <div>
                    <h1 className="font-display text-2xl font-bold text-[#0F1F2E]">
                      مرحبًا، {user.full_name}
                    </h1>
                    <p className="text-sm text-[#4D6073] mt-1">
                      تابع امتحاناتك المقررة ونتائجك وتنبيهات المعلم لصفك الدراسي.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 bg-white border border-[#DCE3EC] rounded-xl divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[#DCE3EC]">
                    <div className="p-5">
                      <div className="text-xs text-[#4D6073]">امتحانات متاحة الآن</div>
                      <div className="mt-1 font-mono text-2xl font-bold text-[#0C5E6B] tabular-nums">
                        {availableExamsCount}
                      </div>
                    </div>
                    <div className="p-5">
                      <div className="text-xs text-[#4D6073]">إجمالي محاولاتك</div>
                      <div className="mt-1 font-mono text-2xl font-bold text-[#0F1F2E] tabular-nums">
                        {stats.attempts_total}
                      </div>
                    </div>
                    <div className="p-5">
                      <div className="text-xs text-[#4D6073]">متوسط درجاتك المصححة</div>
                      <div className="mt-1 font-mono text-2xl font-bold text-[#0F1F2E] tabular-nums">
                        {stats.avg_percentage !== null ? `${stats.avg_percentage}%` : '—'}
                      </div>
                    </div>
                  </div>

                  {announcements.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-base font-semibold text-[#0F1F2E]">تنبيهات المعلم</h2>
                      <div className="bg-white border border-[#DCE3EC] rounded-xl divide-y divide-[#DCE3EC]">
                        {announcements.map((a) => (
                          <div key={a.id} className="p-5 space-y-1">
                            <div className="flex items-center justify-between gap-4">
                              <h3 className="text-sm font-semibold text-[#0F1F2E]">{a.title}</h3>
                              <span className="text-xs text-[#6C7F92] shrink-0">
                                {new Date(a.created_at).toLocaleDateString('ar-EG')}
                              </span>
                            </div>
                            <p className="text-sm leading-relaxed text-[#4D6073] whitespace-pre-wrap">{a.body}</p>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-base font-semibold text-[#0F1F2E]">أحدث الامتحانات المقررة</h2>
                      <button
                        type="button"
                        onClick={() => setTab('exams')}
                        className="text-xs font-medium text-[#0C5E6B] hover:underline"
                      >
                        عرض الكل
                      </button>
                    </div>
                    {exams.length === 0 ? (
                      <div className="p-8 text-center bg-white border border-[#DCE3EC] rounded-xl text-sm text-[#4D6073]">
                        لا توجد امتحانات منشورة لصفك الدراسي حاليًا.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {exams.slice(0, 4).map((exam) => (
                          <div key={exam.id} className="bg-white border border-[#DCE3EC] rounded-xl p-5 flex flex-col justify-between gap-4">
                            <div className="space-y-1.5">
                              <div className="text-xs text-[#4D6073]">
                                {exam.subject} · {exam.duration_minutes} دقيقة · {exam.question_count ?? 0} سؤال
                              </div>
                              <h3 className="text-base font-semibold text-[#0F1F2E]">{exam.title}</h3>
                              {exam.description && (
                                <p className="text-xs text-[#4D6073] line-clamp-2">{exam.description}</p>
                              )}
                            </div>
                            <div className="flex items-center justify-between gap-3 pt-3 border-t border-[#DCE3EC]">
                              <span className="text-xs text-[#4D6073] tabular-nums">
                                المتبقي: {exam.attempts_remaining} محاولة
                              </span>
                              {exam.in_progress_attempt_id ? (
                                <button
                                  type="button"
                                  onClick={() => handleViewResult(exam.in_progress_attempt_id!)}
                                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#92560A] rounded-lg hover:opacity-90"
                                >
                                  <Clock className="w-3.5 h-3.5" />
                                  <span>استكمال الامتحان</span>
                                </button>
                              ) : exam.is_open_now && exam.attempts_remaining > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => handleStartExam(exam.id)}
                                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0C5E6B] rounded-lg hover:bg-[#084852]"
                                >
                                  <Play className="w-3.5 h-3.5" />
                                  <span>بدء الامتحان</span>
                                </button>
                              ) : (
                                <span className="text-xs text-[#6C7F92]">
                                  {exam.availability_note || 'استنفدت المحاولات'}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {tab === 'exams' && (
                <div className="space-y-4">
                  <h2 className="font-display text-xl font-bold text-[#0F1F2E]">الامتحانات المتاحة لصفك</h2>
                  {exams.length === 0 ? (
                    <div className="p-10 text-center bg-white border border-[#DCE3EC] rounded-xl text-sm text-[#4D6073]">
                      لم ينشر المعلم أي امتحانات لصفك الدراسي ({user.grade_name_ar}) حتى الآن.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {exams.map((exam) => (
                        <article key={exam.id} className="bg-white border border-[#DCE3EC] rounded-xl p-6 flex flex-col justify-between gap-5">
                          <div className="space-y-2">
                            <div className="text-xs text-[#4D6073] tabular-nums">
                              {exam.subject} · {exam.duration_minutes} دقيقة · {exam.question_count ?? 0} سؤال · {exam.total_points ?? 0} درجة
                            </div>
                            <h3 className="text-lg font-semibold text-[#0F1F2E]">{exam.title}</h3>
                            {exam.description && (
                              <p className="text-sm leading-relaxed text-[#4D6073]">{exam.description}</p>
                            )}
                            <div className="text-xs text-[#6C7F92] tabular-nums">
                              المحاولات المستخدمة: {exam.attempts_used} من {exam.effective_max_attempts ?? exam.max_attempts}
                              {Boolean(exam.extra_attempts_granted) && ` (تشمل +${exam.extra_attempts_granted} إضافية)`}
                              {exam.best_percentage !== null && ` · أعلى نتيجة: ${exam.best_percentage}%`}
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-3 pt-4 border-t border-[#DCE3EC]">
                            {exam.latest_attempt_id && exam.latest_attempt_status !== 'in_progress' ? (
                              <button
                                type="button"
                                onClick={() => handleViewResult(exam.latest_attempt_id!)}
                                className="text-xs font-medium text-[#0C5E6B] hover:underline"
                              >
                                عرض آخر نتيجة
                              </button>
                            ) : (
                              <span />
                            )}

                            {exam.in_progress_attempt_id ? (
                              <button
                                type="button"
                                onClick={() => handleViewResult(exam.in_progress_attempt_id!)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#92560A] rounded-lg"
                              >
                                استكمال المحاولة
                              </button>
                            ) : exam.is_open_now && exam.attempts_remaining > 0 ? (
                              <button
                                type="button"
                                onClick={() => handleStartExam(exam.id)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg"
                              >
                                بدء الامتحان
                              </button>
                            ) : !exam.is_open_now ? (
                              <span className="text-xs text-[#6C7F92]">{exam.availability_note}</span>
                            ) : exam.pending_extra_attempt_request ? (
                              <span className="text-xs font-medium text-[#92560A]">
                                طلب محاولة إضافية قيد المراجعة
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setExtraReason('');
                                  setExtraModalExam(exam);
                                }}
                                className="px-3.5 py-2 text-xs font-medium text-[#0C5E6B] border border-[#0C5E6B]/40 rounded-lg hover:bg-[#EAF3F5]"
                              >
                                طلب محاولة إضافية
                              </button>
                            )}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === 'results' && (
                <div className="space-y-4">
                  <h2 className="font-display text-xl font-bold text-[#0F1F2E]">سجل المحاولات والنتائج</h2>
                  {attempts.length === 0 ? (
                    <div className="p-10 text-center bg-white border border-[#DCE3EC] rounded-xl text-sm text-[#4D6073]">
                      لم تبدأ أي امتحان بعد.
                    </div>
                  ) : (
                    <div className="bg-white border border-[#DCE3EC] rounded-xl overflow-x-auto">
                      <table className="w-full text-sm text-right">
                        <thead className="bg-[#F8F9FB] border-b border-[#DCE3EC] text-xs text-[#4D6073]">
                          <tr>
                            <th className="py-3 px-4 font-medium">الامتحان</th>
                            <th className="py-3 px-4 font-medium">المحاولة</th>
                            <th className="py-3 px-4 font-medium">الحالة</th>
                            <th className="py-3 px-4 font-medium">الدرجة</th>
                            <th className="py-3 px-4 font-medium">النسبة</th>
                            <th className="py-3 px-4 font-medium">التاريخ</th>
                            <th className="py-3 px-4 font-medium">إجراء</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#DCE3EC]">
                          {attempts.map((a) => (
                            <tr key={a.id} className="hover:bg-[#F8F9FB]">
                              <td className="py-3 px-4">
                                <div className="font-medium text-[#0F1F2E]">{a.exam_title}</div>
                                <div className="text-xs text-[#6C7F92]">{a.exam_subject}</div>
                              </td>
                              <td className="py-3 px-4 font-mono tabular-nums">{a.attempt_number}</td>
                              <td className="py-3 px-4 text-xs">
                                {a.status === 'in_progress' && <span className="text-[#92560A]">قيد الأداء</span>}
                                {a.status !== 'in_progress' && a.needs_manual_grading && <span className="text-[#92560A]">بانتظار التصحيح</span>}
                                {a.status === 'graded' && a.results_visible && (
                                  <span className={a.passed ? 'text-[#116B45] font-medium' : 'text-[#A6292E] font-medium'}>
                                    {a.passed ? 'ناجح' : 'راسب'}
                                  </span>
                                )}
                                {a.status !== 'in_progress' && !a.results_visible && !a.needs_manual_grading && (
                                  <span className="text-[#4D6073]">تم التسليم</span>
                                )}
                              </td>
                              <td className="py-3 px-4 font-mono tabular-nums">
                                {a.results_visible && a.score_earned !== null ? `${a.score_earned} / ${a.score_total}` : '—'}
                              </td>
                              <td className="py-3 px-4 font-mono tabular-nums">
                                {a.results_visible && a.percentage !== null ? `${a.percentage}%` : '—'}
                              </td>
                              <td className="py-3 px-4 text-xs text-[#4D6073]">
                                {new Date(a.submitted_at || a.started_at).toLocaleDateString('ar-EG')}
                              </td>
                              <td className="py-3 px-4">
                                <button
                                  type="button"
                                  onClick={() => handleViewResult(a.id)}
                                  className="text-xs font-medium text-[#0C5E6B] hover:underline whitespace-nowrap"
                                >
                                  {a.status === 'in_progress' ? 'استكمال' : 'عرض التفاصيل'}
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {tab === 'profile' && (
                <div className="max-w-2xl space-y-6">
                  <div className="bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-4">
                    <h2 className="text-base font-semibold text-[#0F1F2E]">بيانات حسابك</h2>
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                      <div>
                        <dt className="text-xs text-[#4D6073]">الاسم الكامل</dt>
                        <dd className="font-medium mt-0.5">{user.full_name}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-[#4D6073]">اسم المستخدم / الهاتف</dt>
                        <dd className="font-mono mt-0.5" dir="ltr">{user.identifier}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-[#4D6073]">المسار التعليمي</dt>
                        <dd className="font-medium mt-0.5">{user.track_ar || '—'}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-[#4D6073]">الصف الدراسي</dt>
                        <dd className="font-medium mt-0.5">{user.grade_name_ar || '—'}</dd>
                      </div>
                    </dl>
                  </div>

                  <div className="bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-4">
                    <div>
                      <h2 className="text-base font-semibold text-[#0F1F2E]">طلب تغيير كلمة المرور</h2>
                      <p className="text-xs leading-relaxed text-[#4D6073] mt-1">
                        لأمان حسابات الطلاب، لا يتم تغيير كلمة المرور ذاتيًا؛ بل يصل طلبك إلى المعلم ولا يُعتمد إلا بعد تحقق المعلم ببصمة وجهه من جهازه المرتبط.
                      </p>
                    </div>
                    {resetMsg && (
                      <div className="p-3 rounded-lg bg-[#EAF5F0] border border-[#B7DEC9] text-xs text-[#116B45]">
                        {resetMsg}
                      </div>
                    )}
                    <form onSubmit={handleRequestPasswordReset} className="space-y-3">
                      <textarea
                        rows={3}
                        value={resetReason}
                        onChange={(e) => setResetReason(e.target.value)}
                        placeholder="سبب طلب تغيير كلمة المرور (اختياري)"
                        className="w-full p-3 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={resetBusy}
                        className="px-4 py-2 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] disabled:opacity-60 rounded-lg"
                      >
                        {resetBusy ? 'جارٍ الإرسال...' : 'إرسال طلب تغيير كلمة المرور'}
                      </button>
                    </form>
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>
      {/* Extra Attempt Request Modal */}
      {extraModalExam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1F2E]/50 p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleRequestExtraAttempt}
            className="w-full max-w-md bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-[#0F1F2E]">طلب محاولة إضافية</h3>
                <p className="text-xs text-[#4D6073] mt-0.5">{extraModalExam.title}</p>
              </div>
              <button type="button" onClick={() => setExtraModalExam(null)} aria-label="إغلاق">
                <X className="w-4 h-4 text-[#4D6073]" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-[#4D6073]">
              أرسل سبب طلب المحاولة الإضافية إلى المعلم. عند موافقته سيُفتح لك الامتحان تلقائيًا.
            </p>
            <textarea
              rows={3}
              required
              value={extraReason}
              onChange={(e) => setExtraReason(e.target.value)}
              placeholder="مثال: انقطع الاتصال بالإنترنت أثناء المحاولة الأولى..."
              className="w-full p-3 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
            />
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#DCE3EC]">
              <button
                type="button"
                onClick={() => setExtraModalExam(null)}
                className="px-4 py-2 text-xs font-medium text-[#4D6073] hover:bg-[#F1F4F8] rounded-lg"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={extraBusy}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] disabled:opacity-60 rounded-lg"
              >
                {extraBusy ? 'جارٍ الإرسال...' : 'إرسال الطلب للمعلم'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
