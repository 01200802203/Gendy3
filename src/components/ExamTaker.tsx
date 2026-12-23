import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, Send } from 'lucide-react';
import type { AttemptDetail } from '../../shared/types.ts';
import { apiFetch } from '../lib/api.ts';
import { SafeImage } from './SafeImage.tsx';

interface ExamTakerProps {
  attempt: AttemptDetail;
  onSubmitted: (updated: AttemptDetail) => void;
  onExit: () => void;
}

function formatRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function ExamTaker({ attempt, onSubmitted, onExit }: ExamTakerProps) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const q of attempt.questions) {
      init[q.id] = q.answer?.answer_value ?? '';
    }
    return init;
  });
  const [currentIndex, setCurrentIndex] = useState(0);
  const [remainingMs, setRemainingMs] = useState(() => Math.max(0, Date.parse(attempt.expires_at) - Date.now()));
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoSubmittedRef = useRef(false);
  const debounceRef = useRef<number | null>(null);
  const dirtyRef = useRef<Set<string>>(new Set());
  const latestAnswersRef = useRef<Record<string, string>>(answers);
  latestAnswersRef.current = answers;

  const persistAnswer = useCallback(
    async (questionId: string, value: string) => {
      setSaveState('saving');
      try {
        await apiFetch(`/api/student/attempts/${attempt.id}/answers`, {
          method: 'PUT',
          body: JSON.stringify({ question_id: questionId, answer_value: value }),
        });
        // Only clear dirty flag if value hasn't changed while request was in flight
        if ((latestAnswersRef.current[questionId] ?? '') === value) {
          dirtyRef.current.delete(questionId);
        }
        setSaveState(dirtyRef.current.size > 0 ? 'saving' : 'saved');
      } catch (err) {
        setSaveState('error');
        setError(err instanceof Error ? err.message : 'تعذر حفظ الإجابة');
      }
    },
    [attempt.id]
  );

  const handleSubmitExam = useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    try {
      // Only send answers that haven't been saved yet (saves huge D1 write quota at scale)
      const unsaved = Array.from(dirtyRef.current).map((question_id) => ({
        question_id,
        answer_value: latestAnswersRef.current[question_id] ?? '',
      }));
      if (unsaved.length > 0) {
        await apiFetch(`/api/student/attempts/${attempt.id}/answers`, {
          method: 'PUT',
          body: JSON.stringify({ answers: unsaved }),
        }).catch(() => null);
        dirtyRef.current.clear();
      }

      const res = await apiFetch<{ attempt: AttemptDetail }>(`/api/student/attempts/${attempt.id}/submit`, {
        method: 'POST',
      });
      onSubmitted(res.attempt);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسليم الامتحان');
      setSubmitting(false);
    }
  }, [attempt.id, onSubmitted, submitting]);

  // Countdown timer synced to server expires_at
  useEffect(() => {
    const id = window.setInterval(() => {
      const left = Math.max(0, Date.parse(attempt.expires_at) - Date.now());
      setRemainingMs(left);
      if (left === 0 && !autoSubmittedRef.current) {
        autoSubmittedRef.current = true;
        handleSubmitExam();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [attempt.expires_at, handleSubmitExam]);

  const handleSelectOrType = (questionId: string, value: string, immediate: boolean) => {
    setAnswers((prev) => {
      const next = { ...prev, [questionId]: value };
      latestAnswersRef.current = next;
      return next;
    });
    dirtyRef.current.add(questionId);
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
    }
    if (immediate) {
      persistAnswer(questionId, value);
    } else {
      debounceRef.current = window.setTimeout(() => {
        persistAnswer(questionId, value);
      }, 2500);
    }
  };

  const currentQuestion = attempt.questions[currentIndex];
  const answeredCount = attempt.questions.filter((q) => (answers[q.id] ?? '').trim().length > 0).length;
  const isUrgent = remainingMs < 5 * 60 * 1000;

  return (
    <div className="min-h-screen bg-[#F8F9FB] text-[#0F1F2E] flex flex-col">
      {/* Exam Header */}
      <header className="sticky top-0 z-30 bg-white border-b border-[#DCE3EC]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-base font-bold text-[#0F1F2E] truncate">{attempt.exam_title}</h1>
            <p className="text-xs text-[#4D6073] truncate">
              {attempt.exam_subject} · محاولة {attempt.attempt_number} · أُجيب على {answeredCount} من {attempt.questions.length}
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-mono text-sm font-semibold tabular-nums ${
                isUrgent
                  ? 'bg-[#FBECEE] border-[#E5B8BE] text-[#A6292E]'
                  : 'bg-[#F1F4F8] border-[#DCE3EC] text-[#0F1F2E]'
              }`}
              aria-live="polite"
            >
              <Clock className="w-4 h-4" aria-hidden="true" />
              <span>{formatRemaining(remainingMs)}</span>
            </div>

            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              <span>تسليم</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 flex-1">
        {error && (
          <div className="mb-4 p-3 rounded-lg bg-[#FBECEE] border border-[#E5B8BE] text-xs text-[#A6292E]">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Active Question */}
          <section className="lg:col-span-8 bg-white border border-[#DCE3EC] rounded-xl p-6 sm:p-8 space-y-6">
            {currentQuestion && (
              <>
                <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#DCE3EC]">
                  <div className="text-sm font-semibold text-[#0C5E6B] tabular-nums">
                    السؤال {currentIndex + 1} من {attempt.questions.length}
                  </div>
                  <div className="text-xs text-[#4D6073] tabular-nums">
                    {currentQuestion.question_type === 'mcq' && 'اختيار من متعدد'}
                    {currentQuestion.question_type === 'true_false' && 'صواب أو خطأ'}
                    {currentQuestion.question_type === 'short_answer' && 'إجابة قصيرة'}
                    {currentQuestion.question_type === 'essay' && 'سؤال مقالي'}
                    {' · '}
                    {currentQuestion.points} درجة
                  </div>
                </div>

                <div className="text-base sm:text-lg font-medium leading-relaxed text-[#0F1F2E] whitespace-pre-wrap">
                  {currentQuestion.prompt}
                </div>

                {currentQuestion.image_url && (
                  <div className="rounded-lg overflow-hidden border border-[#DCE3EC] bg-[#F8F9FB]">
                    <SafeImage
                      src={currentQuestion.image_url}
                      alt={`مرفق السؤال ${currentIndex + 1}`}
                      className="max-h-96 w-full object-contain"
                    />
                  </div>
                )}

                {(currentQuestion.question_type === 'mcq' || currentQuestion.question_type === 'true_false') && (
                  <div className="space-y-2.5">
                    {currentQuestion.options.map((opt) => {
                      const selected = answers[currentQuestion.id] === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleSelectOrType(currentQuestion.id, opt.id, true)}
                          className={`w-full text-right p-4 rounded-lg border transition-colors flex items-center gap-3 ${
                            selected
                              ? 'bg-[#EAF3F5] border-[#0C5E6B] text-[#0F1F2E] font-medium'
                              : 'bg-white border-[#DCE3EC] text-[#0F1F2E] hover:border-[#C4CFDD]'
                          }`}
                        >
                          <span
                            className={`w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center ${
                              selected ? 'border-[#0C5E6B]' : 'border-[#C4CFDD]'
                            }`}
                          >
                            {selected && <span className="w-2 h-2 rounded-full bg-[#0C5E6B]" />}
                          </span>
                          <span className="text-sm leading-relaxed">{opt.text}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {currentQuestion.question_type === 'short_answer' && (
                  <input
                    type="text"
                    value={answers[currentQuestion.id] ?? ''}
                    onChange={(e) => handleSelectOrType(currentQuestion.id, e.target.value, false)}
                    placeholder="اكتب إجابتك القصيرة هنا..."
                    className="w-full h-12 px-4 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                  />
                )}

                {currentQuestion.question_type === 'essay' && (
                  <textarea
                    rows={6}
                    value={answers[currentQuestion.id] ?? ''}
                    onChange={(e) => handleSelectOrType(currentQuestion.id, e.target.value, false)}
                    placeholder="اكتب إجابتك الكاملة هنا..."
                    className="w-full p-4 rounded-lg border border-[#DCE3EC] text-sm leading-relaxed focus:border-[#0C5E6B] focus:outline-none"
                  />
                )}

                <div className="pt-4 border-t border-[#DCE3EC] flex items-center justify-between gap-4">
                  <div className="text-xs text-[#4D6073] flex items-center gap-1.5">
                    {saveState === 'saving' && 'جارٍ الحفظ...'}
                    {saveState === 'saved' && (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#116B45]" aria-hidden="true" />
                        <span className="text-[#116B45]">تم حفظ الإجابة على الخادم</span>
                      </>
                    )}
                    {saveState === 'error' && <span className="text-[#A6292E]">تعذر الحفظ — أعد المحاولة</span>}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={currentIndex === 0}
                      onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                      className="px-4 py-2 text-sm font-medium border border-[#DCE3EC] rounded-lg text-[#0F1F2E] disabled:opacity-40 hover:bg-[#F1F4F8]"
                    >
                      السابق
                    </button>
                    {currentIndex < attempt.questions.length - 1 ? (
                      <button
                        type="button"
                        onClick={() => setCurrentIndex((i) => Math.min(attempt.questions.length - 1, i + 1))}
                        className="px-4 py-2 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg"
                      >
                        التالي
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmOpen(true)}
                        className="px-4 py-2 text-sm font-medium text-white bg-[#116B45] hover:opacity-90 rounded-lg"
                      >
                        مراجعة وتسليم
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </section>

          {/* Navigator Palette */}
          <aside className="lg:col-span-4 bg-white border border-[#DCE3EC] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0F1F2E]">خريطة الأسئلة</h2>
              <span className="text-xs text-[#4D6073] tabular-nums">
                {answeredCount} / {attempt.questions.length}
              </span>
            </div>

            <div className="grid grid-cols-5 gap-2">
              {attempt.questions.map((q, idx) => {
                const answered = (answers[q.id] ?? '').trim().length > 0;
                const active = idx === currentIndex;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setCurrentIndex(idx)}
                    className={`h-10 rounded-lg border text-xs font-mono font-semibold tabular-nums transition-colors ${
                      active
                        ? 'bg-[#0C5E6B] border-[#0C5E6B] text-white'
                        : answered
                          ? 'bg-[#EAF3F5] border-[#0C5E6B]/40 text-[#0C5E6B]'
                          : 'bg-white border-[#DCE3EC] text-[#4D6073] hover:border-[#C4CFDD]'
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>

            <p className="text-xs leading-relaxed text-[#4D6073] pt-2 border-t border-[#DCE3EC]">
              تُحفظ إجاباتك تلقائيًا. يمكنك الخروج مؤقتًا والعودة طالما لم ينتهِ الوقت المحدد.
            </p>

            <button
              type="button"
              onClick={onExit}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-[#4D6073] border border-[#DCE3EC] rounded-lg hover:bg-[#F1F4F8]"
            >
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              <span>العودة إلى لوحتي</span>
            </button>
          </aside>
        </div>
      </main>

      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1F2E]/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-4 shadow-xl">
            <h3 className="text-lg font-semibold text-[#0F1F2E]">تأكيد تسليم الامتحان</h3>
            <p className="text-sm leading-relaxed text-[#4D6073]">
              أجبت على <span className="font-semibold text-[#0F1F2E] tabular-nums">{answeredCount}</span> من أصل{' '}
              <span className="font-semibold text-[#0F1F2E] tabular-nums">{attempt.questions.length}</span> سؤال. بعد التسليم لن تتمكن من تعديل إجابات هذه المحاولة.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#DCE3EC]">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                disabled={submitting}
                className="px-4 py-2 text-sm text-[#4D6073] hover:bg-[#F1F4F8] rounded-lg"
              >
                متابعة الحل
              </button>
              <button
                type="button"
                onClick={handleSubmitExam}
                disabled={submitting}
                className="px-4 py-2 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] disabled:opacity-60 rounded-lg"
              >
                {submitting ? 'جارٍ التسليم...' : 'تسليم نهائي'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
