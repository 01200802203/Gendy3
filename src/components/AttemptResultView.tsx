import { ArrowRight, CheckCircle2, Clock, Printer, XCircle } from 'lucide-react';
import type { AttemptDetail } from '../../shared/types.ts';
import { SafeImage } from './SafeImage.tsx';

interface AttemptResultViewProps {
  attempt: AttemptDetail;
  onBack: () => void;
}

export function AttemptResultView({ attempt, onBack }: AttemptResultViewProps) {
  const showAnswers = attempt.results_visible && attempt.allow_review;

  return (
    <div className="min-h-screen bg-[#F8F9FB] text-[#0F1F2E]">
      <header className="no-print sticky top-0 z-20 bg-white border-b border-[#DCE3EC]">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 text-sm font-medium text-[#4D6073] hover:text-[#0F1F2E]"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
            <span>العودة</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-[#DCE3EC] rounded-lg text-[#0F1F2E] hover:bg-[#F1F4F8]"
          >
            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
            <span>طباعة التقرير</span>
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-8 space-y-6">
        <div className="bg-white border border-[#DCE3EC] rounded-xl p-6 sm:p-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div>
              <p className="text-xs text-[#4D6073]">
                {attempt.exam_subject} · محاولة {attempt.attempt_number}
                {attempt.grade_name_ar ? ` · ${attempt.grade_name_ar}` : ''}
              </p>
              <h1 className="mt-1 font-display text-2xl font-bold text-[#0F1F2E]">{attempt.exam_title}</h1>
            </div>

            {!attempt.results_visible ? (
              <div className="inline-flex items-center gap-2 text-sm font-medium text-[#92560A]">
                <Clock className="w-4 h-4" aria-hidden="true" />
                <span>النتيجة قيد المراجعة أو لم يحن موعد إعلانها</span>
              </div>
            ) : attempt.needs_manual_grading ? (
              <div className="inline-flex items-center gap-2 text-sm font-medium text-[#92560A]">
                <Clock className="w-4 h-4" aria-hidden="true" />
                <span>تحت انتظار تصحيح الأسئلة المقالية</span>
              </div>
            ) : attempt.passed ? (
              <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#116B45]">
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                <span>ناجح</span>
              </div>
            ) : (
              <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#A6292E]">
                <XCircle className="w-4 h-4" aria-hidden="true" />
                <span>يحتاج إلى إعادة ومراجعة</span>
              </div>
            )}
          </div>

          {attempt.results_visible && (
            <div className="grid grid-cols-2 sm:grid-cols-4 border-t border-[#DCE3EC] pt-5 gap-4">
              <div>
                <div className="text-xs text-[#4D6073]">الدرجة الحاصل عليها</div>
                <div className="mt-1 font-mono text-xl font-bold text-[#0F1F2E] tabular-nums">
                  {attempt.score_earned} / {attempt.score_total}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#4D6073]">النسبة المئوية</div>
                <div className="mt-1 font-mono text-xl font-bold text-[#0C5E6B] tabular-nums">
                  {attempt.percentage}%
                </div>
              </div>
              <div>
                <div className="text-xs text-[#4D6073]">درجة النجاح</div>
                <div className="mt-1 font-mono text-xl font-bold text-[#0F1F2E] tabular-nums">
                  {attempt.pass_percent}%
                </div>
              </div>
              <div>
                <div className="text-xs text-[#4D6073]">تاريخ التسليم</div>
                <div className="mt-1 text-sm font-medium text-[#0F1F2E]">
                  {attempt.submitted_at ? new Date(attempt.submitted_at).toLocaleString('ar-EG') : '—'}
                </div>
              </div>
            </div>
          )}

          {attempt.results_visible && attempt.teacher_feedback && (
            <div className="p-4 rounded-lg bg-[#EAF3F5] border border-[#C6DEE3] space-y-1">
              <div className="text-xs font-semibold text-[#0C5E6B]">ملاحظة المعلم العامة</div>
              <p className="text-sm leading-relaxed text-[#0F1F2E]">{attempt.teacher_feedback}</p>
            </div>
          )}
        </div>

        {showAnswers && (
          <div className="space-y-4">
            <h2 className="font-display text-lg font-bold text-[#0F1F2E]">مراجعة الإجابات</h2>
            {attempt.questions.map((q, idx) => {
              const studentAns = q.answer?.answer_value ?? '';
              const correctAns = q.correct_answer ?? '';
              const optText = (id: string) => q.options.find((o) => o.id === id)?.text ?? id;
              const isCorrect = q.answer?.is_correct;

              return (
                <article key={q.id} className="bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-3">
                  <div className="flex items-center justify-between gap-4 text-xs">
                    <span className="font-semibold text-[#0F1F2E] tabular-nums">
                      السؤال {idx + 1} · {q.points} درجة
                    </span>
                    <span
                      className={`font-semibold tabular-nums ${
                        isCorrect === true
                          ? 'text-[#116B45]'
                          : isCorrect === false
                            ? 'text-[#A6292E]'
                            : 'text-[#4D6073]'
                      }`}
                    >
                      {q.answer?.points_awarded !== null && q.answer?.points_awarded !== undefined
                        ? `${q.answer.points_awarded} / ${q.points}`
                        : 'قيد التصحيح'}
                    </span>
                  </div>

                  <p className="text-sm sm:text-base font-medium leading-relaxed text-[#0F1F2E] whitespace-pre-wrap">
                    {q.prompt}
                  </p>

                  {q.image_url && (
                    <SafeImage
                      src={q.image_url}
                      alt={`صورة السؤال ${idx + 1}`}
                      className="max-h-72 rounded-lg border border-[#DCE3EC] object-contain"
                    />
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm pt-2 border-t border-[#DCE3EC]">
                    <div>
                      <div className="text-xs text-[#4D6073] mb-1">إجابتك</div>
                      <div className="font-medium text-[#0F1F2E] whitespace-pre-wrap">
                        {studentAns
                          ? q.question_type === 'mcq' || q.question_type === 'true_false'
                            ? optText(studentAns)
                            : studentAns
                          : 'لم تتم الإجابة'}
                      </div>
                    </div>
                    {correctAns && q.question_type !== 'essay' && (
                      <div>
                        <div className="text-xs text-[#4D6073] mb-1">الإجابة النموذجية</div>
                        <div className="font-medium text-[#116B45]">
                          {q.question_type === 'mcq' || q.question_type === 'true_false'
                            ? optText(correctAns)
                            : correctAns.replace(/\|/g, ' أو ')}
                        </div>
                      </div>
                    )}
                  </div>

                  {q.answer?.teacher_comment && (
                    <div className="p-3 rounded-lg bg-[#FAF2E5] border border-[#E7D0A7] text-xs text-[#92560A]">
                      تعليق المعلم: {q.answer.teacher_comment}
                    </div>
                  )}

                  {q.explanation && (
                    <div className="text-xs leading-relaxed text-[#4D6073]">
                      توضيح: {q.explanation}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
