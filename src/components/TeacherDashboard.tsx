import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  ClipboardCheck,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  Fingerprint,
  History,
  ImagePlus,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Pencil,
  Plus,
  Repeat,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  AnnouncementItem,
  AttemptDetail,
  AuditLogItem,
  ExamKind,
  ExamRecord,
  ExamStatus,
  ExtraAttemptRequestItem,
  GradeItem,
  PasswordResetRequestItem,
  QuestionOption,
  QuestionRecord,
  QuestionType,
  ShowResultsMode,
  TeacherOverview,
  UserProfile,
} from '../../shared/types.ts';
import { apiFetch, downloadAuthenticatedCsv, downloadAuthenticatedFile } from '../lib/api.ts';
import { checkWebAuthnSupport, enrollTeacherBiometric } from '../lib/webauthnClient.ts';
import { MultiGradePicker } from './GradePicker.tsx';
import { BiometricGateModal } from './BiometricGateModal.tsx';
import { SafeImage } from './SafeImage.tsx';
import { StudentMonitoringView } from './StudentMonitoringView.tsx';

type TeacherTab =
  | 'overview'
  | 'monitoring'
  | 'exams'
  | 'grading'
  | 'students'
  | 'requests'
  | 'extra_attempts'
  | 'announcements'
  | 'security';

interface StudentRow extends UserProfile {
  attempts_count: number;
}

interface StudentAttemptHistoryRow {
  id: string;
  exam_id: string;
  exam_title: string;
  exam_subject: string;
  attempt_number: number;
  status: string;
  score_earned: number;
  score_total: number;
  percentage: number;
  passed: number | null;
  needs_manual_grading: number;
  started_at: string;
  submitted_at: string | null;
}

interface TeacherDashboardProps {
  user: UserProfile;
  grades: GradeItem[];
  onRefreshUser: () => void;
  onLogout: () => void;
}

export function TeacherDashboard({ user, grades, onRefreshUser, onLogout }: TeacherDashboardProps) {
  const [tab, setTab] = useState<TeacherTab>('overview');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [overview, setOverview] = useState<TeacherOverview | null>(null);
  const [exams, setExams] = useState<ExamRecord[]>([]);
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [requests, setRequests] = useState<PasswordResetRequestItem[]>([]);
  const [extraRequests, setExtraRequests] = useState<ExtraAttemptRequestItem[]>([]);
  const [extraGrantCounts, setExtraGrantCounts] = useState<Record<string, number>>({});
  const [extraNotes, setExtraNotes] = useState<Record<string, string>>({});
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);

  // Exam builder state
  const [examFormOpen, setExamFormOpen] = useState(false);
  const [editingExamId, setEditingExamId] = useState<string | null>(null);
  const [examForm, setExamForm] = useState({
    title: '',
    description: '',
    subject: '',
    exam_kind: 'exam' as ExamKind,
    duration_minutes: 30,
    pass_percent: 50,
    max_attempts: 1,
    shuffle_questions: true,
    shuffle_options: false,
    show_results_mode: 'immediate' as ShowResultsMode,
    allow_review: true,
    status: 'draft' as ExamStatus,
    opens_at: '',
    closes_at: '',
    grade_ids: [] as string[],
  });

  // Active Exam Questions Editor
  const [activeExam, setActiveExam] = useState<ExamRecord | null>(null);
  const [examQuestions, setExamQuestions] = useState<QuestionRecord[]>([]);
  const [qForm, setQForm] = useState({
    question_type: 'mcq' as QuestionType,
    prompt: '',
    points: 1,
    correct_answer: 'opt_1',
    explanation: '',
    image_key: null as string | null,
    image_url: null as string | null,
    auto_grade: true,
    options: [
      { id: 'opt_1', text: '' },
      { id: 'opt_2', text: '' },
      { id: 'opt_3', text: '' },
      { id: 'opt_4', text: '' },
    ] as QuestionOption[],
  });
  const [uploadingImage, setUploadingImage] = useState(false);
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);

  // Grading state
  const [selectedGradingExamId, setSelectedGradingExamId] = useState<string>('');
  const [examAttempts, setExamAttempts] = useState<Array<{
    id: string;
    student_id: string;
    student_name: string;
    student_identifier: string;
    grade_name_ar: string | null;
    attempt_number: number;
    status: string;
    score_earned: number;
    score_total: number;
    percentage: number;
    passed: number | null;
    needs_manual_grading: number;
    submitted_at: string | null;
    started_at: string;
  }>>([]);
  const [gradingAttempt, setGradingAttempt] = useState<AttemptDetail | null>(null);
  const [gradeInputs, setGradeInputs] = useState<Record<string, { points: string; comment: string }>>({});
  const [attemptFeedback, setAttemptFeedback] = useState('');

  // Students filters & attempt history modal
  const [studentSearch, setStudentSearch] = useState('');
  const [studentGradeFilter, setStudentGradeFilter] = useState('');
  const [historyModal, setHistoryModal] = useState<{
    open: boolean;
    studentName: string;
    loading: boolean;
    attempts: StudentAttemptHistoryRow[];
  }>({ open: false, studentName: '', loading: false, attempts: [] });

  // Announcements form
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annGradeId, setAnnGradeId] = useState('');

  // Security / WebAuthn state
  const [deviceLabel, setDeviceLabel] = useState('جهاز المعلم الأساسي');
  const [supportInfo, setSupportInfo] = useState<{ supported: boolean; platformAvailable: boolean; inIframe: boolean; reason?: string } | null>(null);
  const [enrollBusy, setEnrollBusy] = useState(false);

  // Biometric gate modal state
  const [bioModal, setBioModal] = useState<{
    open: boolean;
    title: string;
    description: string;
    scope: 'change_teacher_password' | 'reset_student_password' | 'unbind_device';
    targetId?: string;
    targetName?: string;
    kind?: 'teacher_pwd' | 'student_pwd' | 'approve_req' | 'unbind';
  }>({ open: false, title: '', description: '', scope: 'change_teacher_password' });
  const [modalNewPassword, setModalNewPassword] = useState('');
  const [modalNote, setModalNote] = useState('');

  const notify = useCallback((kind: 'ok' | 'err', text: string) => {
    setFeedback({ kind, text });
    window.setTimeout(() => setFeedback(null), 5000);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [ov, ex, prq, ear, ann, logs] = await Promise.all([
        apiFetch<TeacherOverview>('/api/teacher/overview'),
        apiFetch<{ exams: ExamRecord[] }>('/api/teacher/exams'),
        apiFetch<{ requests: PasswordResetRequestItem[] }>('/api/teacher/password-requests'),
        apiFetch<{ requests: ExtraAttemptRequestItem[] }>('/api/teacher/extra-attempt-requests'),
        apiFetch<{ announcements: AnnouncementItem[] }>('/api/teacher/announcements'),
        apiFetch<{ logs: AuditLogItem[] }>('/api/teacher/audit-logs'),
      ]);
      setOverview(ov);
      setExams(ex.exams);
      setRequests(prq.requests);
      setExtraRequests(ear.requests);
      setAnnouncements(ann.announcements);
      setAuditLogs(logs.logs);
      if (ex.exams.length > 0 && !selectedGradingExamId) {
        setSelectedGradingExamId(ex.exams[0].id);
      }
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر تحميل بيانات لوحة المعلم');
    }
  }, [selectedGradingExamId]);

  const loadStudents = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (studentSearch.trim()) qs.set('q', studentSearch.trim());
      if (studentGradeFilter) qs.set('grade_id', studentGradeFilter);
      const res = await apiFetch<{ students: StudentRow[] }>(`/api/teacher/students?${qs.toString()}`);
      setStudents(res.students);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر تحميل قائمة الطلاب');
    }
  }, [studentSearch, studentGradeFilter]);

  const loadExamAttempts = useCallback(async (examId: string) => {
    if (!examId) {
      setExamAttempts([]);
      return;
    }
    try {
      const res = await apiFetch<{ attempts: typeof examAttempts }>(`/api/teacher/exams/${examId}/attempts`);
      setExamAttempts(res.attempts);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر تحميل المحاولات');
    }
  }, []);

  useEffect(() => {
    loadAll();
    checkWebAuthnSupport().then(setSupportInfo);
  }, [loadAll]);

  useEffect(() => {
    if (tab === 'students') loadStudents();
  }, [tab, loadStudents]);

  useEffect(() => {
    if (tab === 'grading' && selectedGradingExamId) {
      loadExamAttempts(selectedGradingExamId);
    }
  }, [tab, selectedGradingExamId, loadExamAttempts]);

  const openExamDetails = async (examId: string) => {
    try {
      const res = await apiFetch<{ exam: ExamRecord; questions: QuestionRecord[] }>(`/api/teacher/exams/${examId}`);
      setActiveExam(res.exam);
      setExamQuestions(res.questions);
      setEditingQuestionId(null);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر فتح تفاصيل الامتحان');
    }
  };

  const resetExamForm = () => {
    setEditingExamId(null);
    setExamForm({
      title: '',
      description: '',
      subject: '',
      exam_kind: 'exam',
      duration_minutes: 30,
      pass_percent: 50,
      max_attempts: 1,
      shuffle_questions: true,
      shuffle_options: false,
      show_results_mode: 'immediate',
      allow_review: true,
      status: 'draft',
      opens_at: '',
      closes_at: '',
      grade_ids: [],
    });
  };

  const handleSaveExam = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        ...examForm,
        opens_at: examForm.opens_at ? new Date(examForm.opens_at).toISOString() : null,
        closes_at: examForm.closes_at ? new Date(examForm.closes_at).toISOString() : null,
      };
      if (editingExamId) {
        await apiFetch(`/api/teacher/exams/${editingExamId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        notify('ok', 'تم تحديث إعدادات الامتحان');
        if (activeExam?.id === editingExamId) openExamDetails(editingExamId);
      } else {
        const res = await apiFetch<{ id: string }>('/api/teacher/exams', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        notify('ok', 'تم إنشاء الامتحان — يمكنك الآن إضافة الأسئلة');
        await openExamDetails(res.id);
      }
      setExamFormOpen(false);
      resetExamForm();
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر حفظ الامتحان');
    }
  };

  const handleToggleExamStatus = async (exam: ExamRecord, nextStatus: ExamStatus) => {
    try {
      await apiFetch(`/api/teacher/exams/${exam.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      notify('ok', nextStatus === 'published' ? 'تم نشر الامتحان للطلاب' : 'تم تحديث حالة الامتحان');
      loadAll();
      if (activeExam?.id === exam.id) openExamDetails(exam.id);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر تغيير حالة الامتحان');
    }
  };

  const handleDuplicateExam = async (examId: string) => {
    try {
      await apiFetch(`/api/teacher/exams/${examId}/duplicate`, { method: 'POST' });
      notify('ok', 'تم نسخ الامتحان كمسودة جديدة');
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر نسخ الامتحان');
    }
  };

  const handleDeleteExam = async (examId: string) => {
    if (!window.confirm('هل أنت متأكد من حذف هذا الامتحان وجميع أسئلته ومحاولاته؟')) return;
    try {
      await apiFetch(`/api/teacher/exams/${examId}`, { method: 'DELETE' });
      if (activeExam?.id === examId) setActiveExam(null);
      notify('ok', 'تم حذف الامتحان');
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر حذف الامتحان');
    }
  };

  const handleUploadImage = async (file: File) => {
    setUploadingImage(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch<{ object_key: string; url: string }>('/api/teacher/media/upload', {
        method: 'POST',
        body: fd,
      });
      setQForm((prev) => ({ ...prev, image_key: res.object_key, image_url: res.url }));
      notify('ok', 'تم رفع الصورة وحفظها بنجاح');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر رفع الصورة');
    } finally {
      setUploadingImage(false);
    }
  };

  const resetQuestionForm = (nextType: QuestionType = 'mcq') => {
    setEditingQuestionId(null);
    setQForm({
      question_type: nextType,
      prompt: '',
      points: 1,
      correct_answer: nextType === 'true_false' ? 'true' : nextType === 'mcq' ? 'opt_1' : '',
      explanation: '',
      image_key: null,
      image_url: null,
      auto_grade: nextType !== 'essay',
      options: [
        { id: 'opt_1', text: '' },
        { id: 'opt_2', text: '' },
        { id: 'opt_3', text: '' },
        { id: 'opt_4', text: '' },
      ],
    });
  };

  const handleEditQuestion = (q: QuestionRecord) => {
    setEditingQuestionId(q.id);
    const defaultOptions: QuestionOption[] = [
      { id: 'opt_1', text: '' },
      { id: 'opt_2', text: '' },
      { id: 'opt_3', text: '' },
      { id: 'opt_4', text: '' },
    ];
    setQForm({
      question_type: q.question_type,
      prompt: q.prompt,
      points: q.points,
      correct_answer: q.correct_answer ?? '',
      explanation: q.explanation ?? '',
      image_key: q.image_key,
      image_url: q.image_url,
      auto_grade: q.auto_grade,
      options: q.question_type === 'mcq' && q.options.length > 0 ? q.options : defaultOptions,
    });
    document.getElementById('question-editor-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleAddQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeExam) return;
    try {
      if (editingQuestionId) {
        await apiFetch(`/api/teacher/questions/${editingQuestionId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            prompt: qForm.prompt,
            points: qForm.points,
            correct_answer: qForm.correct_answer,
            explanation: qForm.explanation,
            image_key: qForm.image_key,
            auto_grade: qForm.auto_grade,
            options: qForm.question_type === 'mcq' ? qForm.options : undefined,
          }),
        });
        notify('ok', 'تم حفظ تعديلات السؤال بنجاح');
      } else {
        await apiFetch(`/api/teacher/exams/${activeExam.id}/questions`, {
          method: 'POST',
          body: JSON.stringify(qForm),
        });
        notify('ok', 'تمت إضافة السؤال إلى الامتحان');
      }
      resetQuestionForm(qForm.question_type);
      openExamDetails(activeExam.id);
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : editingQuestionId ? 'تعذر تعديل السؤال' : 'تعذر إضافة السؤال');
    }
  };

  const handleDeleteQuestion = async (qid: string) => {
    if (!activeExam) return;
    if (!window.confirm('هل أنت متأكد من حذف هذا السؤال؟')) return;
    try {
      await apiFetch(`/api/teacher/questions/${qid}`, { method: 'DELETE' });
      if (editingQuestionId === qid) resetQuestionForm(qForm.question_type);
      openExamDetails(activeExam.id);
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر حذف السؤال');
    }
  };

  const openGradingAttempt = async (attemptId: string) => {
    try {
      const res = await apiFetch<{ attempt: AttemptDetail }>(`/api/teacher/attempts/${attemptId}`);
      setGradingAttempt(res.attempt);
      setAttemptFeedback(res.attempt.teacher_feedback || '');
      const map: Record<string, { points: string; comment: string }> = {};
      for (const q of res.attempt.questions) {
        map[q.id] = {
          points: q.answer?.points_awarded !== null && q.answer?.points_awarded !== undefined ? String(q.answer.points_awarded) : '',
          comment: q.answer?.teacher_comment ?? '',
        };
      }
      setGradeInputs(map);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر فتح المحاولة للتصحيح');
    }
  };

  const handleSaveGrading = async () => {
    if (!gradingAttempt) return;
    try {
      const gradesPayload = gradingAttempt.questions
        .filter((q) => gradeInputs[q.id]?.points !== '')
        .map((q) => ({
          question_id: q.id,
          points_awarded: Number(gradeInputs[q.id]?.points ?? 0),
          teacher_comment: gradeInputs[q.id]?.comment ?? '',
        }));
      const res = await apiFetch<{ attempt: AttemptDetail }>(`/api/teacher/attempts/${gradingAttempt.id}/grade`, {
        method: 'POST',
        body: JSON.stringify({
          grades: gradesPayload,
          teacher_feedback: attemptFeedback,
        }),
      });
      setGradingAttempt(res.attempt);
      notify('ok', 'تم حفظ الدرجات والملاحظات وتحديث النتيجة النهائية');
      if (selectedGradingExamId) loadExamAttempts(selectedGradingExamId);
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر حفظ التصحيح');
    }
  };

  const handleReopenAttempt = async (attemptId: string) => {
    try {
      await apiFetch(`/api/teacher/attempts/${attemptId}/reopen`, {
        method: 'POST',
        body: JSON.stringify({ extra_minutes: 30 }),
      });
      notify('ok', 'تمت إعادة فتح المحاولة لمدة 30 دقيقة إضافية');
      if (selectedGradingExamId) loadExamAttempts(selectedGradingExamId);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر إعادة فتح المحاولة');
    }
  };

  const handleDeleteAttempt = async (attemptId: string) => {
    if (!window.confirm('حذف هذه المحاولة سيتيح للطالب إعادة الاختبار. هل تريد المتابعة؟')) return;
    try {
      await apiFetch(`/api/teacher/attempts/${attemptId}`, { method: 'DELETE' });
      notify('ok', 'تم حذف المحاولة');
      if (gradingAttempt?.id === attemptId) setGradingAttempt(null);
      if (selectedGradingExamId) loadExamAttempts(selectedGradingExamId);
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر حذف المحاولة');
    }
  };

  const handleToggleStudentStatus = async (student: StudentRow) => {
    const next = student.status === 'suspended' ? 'active' : 'suspended';
    try {
      await apiFetch(`/api/teacher/students/${student.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      notify('ok', next === 'suspended' ? 'تم تعليق حساب الطالب' : 'تم تفعيل حساب الطالب');
      loadStudents();
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر تغيير حالة الطالب');
    }
  };

  const handleChangeStudentGrade = async (studentId: string, gradeId: string) => {
    try {
      await apiFetch(`/api/teacher/students/${studentId}/grade`, {
        method: 'PATCH',
        body: JSON.stringify({ grade_id: gradeId }),
      });
      notify('ok', 'تم تحديث الصف الدراسي للطالب');
      loadStudents();
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر تغيير صف الطالب');
    }
  };

  const handleOpenStudentHistory = async (student: StudentRow) => {
    setHistoryModal({ open: true, studentName: student.full_name, loading: true, attempts: [] });
    try {
      const res = await apiFetch<{ attempts: StudentAttemptHistoryRow[] }>(`/api/teacher/students/${student.id}/attempts`);
      setHistoryModal({ open: true, studentName: student.full_name, loading: false, attempts: res.attempts });
    } catch (err) {
      setHistoryModal((prev) => ({ ...prev, loading: false }));
      notify('err', err instanceof Error ? err.message : 'تعذر تحميل سجل محاولات الطالب');
    }
  };

  const handleGrantExtraAttempt = async (examId: string, studentId: string, studentName: string) => {
    try {
      await apiFetch(`/api/teacher/exams/${examId}/grant-extra-attempt`, {
        method: 'POST',
        body: JSON.stringify({ student_id: studentId, count: 1 }),
      });
      notify('ok', `تم منح محاولة إضافية واحدة للطالب (${studentName})`);
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر منح محاولة إضافية');
    }
  };

  const handleApproveExtraRequest = async (reqItem: ExtraAttemptRequestItem) => {
    const count = Math.max(1, Math.min(10, Number(extraGrantCounts[reqItem.id] ?? 1)));
    const note = extraNotes[reqItem.id] ?? '';
    try {
      await apiFetch(`/api/teacher/extra-attempt-requests/${reqItem.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ granted_count: count, note }),
      });
      notify('ok', `تمت الموافقة ومنح ${count} محاولة إضافية للطالب (${reqItem.student_name})`);
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر اعتماد طلب المحاولة الإضافية');
    }
  };

  const handleRejectExtraRequest = async (reqItem: ExtraAttemptRequestItem) => {
    const note = extraNotes[reqItem.id] ?? '';
    try {
      await apiFetch(`/api/teacher/extra-attempt-requests/${reqItem.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      });
      notify('ok', 'تم رفض طلب المحاولة الإضافية');
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر رفض الطلب');
    }
  };

  const handleEnrollBiometric = async () => {
    setEnrollBusy(true);
    try {
      const res = await enrollTeacherBiometric(deviceLabel.trim() || 'جهاز المعلم الأساسي');
      notify('ok', `تم ربط الجهاز الأساسي بنجاح: ${res.device_label}`);
      onRefreshUser();
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر ربط بصمة الجهاز');
    } finally {
      setEnrollBusy(false);
    }
  };

  const handleBioVerified = async (token: string) => {
    if (bioModal.kind === 'teacher_pwd') {
      await apiFetch('/api/auth/teacher/change-password', {
        method: 'POST',
        body: JSON.stringify({ verification_token: token, new_password: modalNewPassword }),
      });
      notify('ok', 'تم تغيير كلمة مرور المعلم بعد التحقق من بصمة الجهاز');
    } else if (bioModal.kind === 'student_pwd' && bioModal.targetId) {
      await apiFetch(`/api/teacher/students/${bioModal.targetId}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ verification_token: token, new_password: modalNewPassword }),
      });
      notify('ok', `تمت إعادة تعيين كلمة مرور الطالب (${bioModal.targetName}) بنجاح`);
    } else if (bioModal.kind === 'approve_req' && bioModal.targetId) {
      await apiFetch(`/api/teacher/password-requests/${bioModal.targetId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ verification_token: token, new_password: modalNewPassword, note: modalNote }),
      });
      notify('ok', 'تم اعتماد الطلب وتحديث كلمة مرور الطالب بنجاح');
      loadAll();
    } else if (bioModal.kind === 'unbind') {
      await apiFetch('/api/webauthn/unbind', {
        method: 'POST',
        body: JSON.stringify({ verification_token: token }),
      });
      notify('ok', 'تم إلغاء ربط الجهاز الأساسي — يمكنك الآن تسجيل جهاز جديد');
      onRefreshUser();
      loadAll();
    }
    setModalNewPassword('');
    setModalNote('');
    setBioModal((prev) => ({ ...prev, open: false }));
  };

  const handleCreateAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/teacher/announcements', {
        method: 'POST',
        body: JSON.stringify({ title: annTitle, body: annBody, grade_id: annGradeId || null }),
      });
      setAnnTitle('');
      setAnnBody('');
      setAnnGradeId('');
      notify('ok', 'تم نشر التنبيه للطلاب');
      loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'تعذر نشر التنبيه');
    }
  };

  const navItems: Array<{ key: TeacherTab; label: string; icon: React.ReactNode; count?: number }> = [
    { key: 'overview', label: 'نظرة عامة', icon: <LayoutDashboard className="w-4 h-4" /> },
    { key: 'monitoring', label: 'مراقبة الطلاب', icon: <Activity className="w-4 h-4" /> },
    { key: 'exams', label: 'الامتحانات والأسئلة', icon: <BookOpen className="w-4 h-4" /> },
    {
      key: 'grading',
      label: 'التصحيح والمحاولات',
      icon: <ClipboardCheck className="w-4 h-4" />,
      count: overview?.attempts_pending_grading,
    },
    { key: 'students', label: 'الطلاب', icon: <Users className="w-4 h-4" /> },
    {
      key: 'requests',
      label: 'طلبات كلمات المرور',
      icon: <KeyRound className="w-4 h-4" />,
      count: overview?.password_requests_pending,
    },
    {
      key: 'extra_attempts',
      label: 'طلبات المحاولات',
      icon: <Repeat className="w-4 h-4" />,
      count: overview?.extra_attempt_requests_pending,
    },
    { key: 'announcements', label: 'التنبيهات', icon: <Bell className="w-4 h-4" /> },
    { key: 'security', label: 'الأمان والبصمة', icon: <ShieldCheck className="w-4 h-4" /> },
  ];

  return (
    <div className="min-h-screen bg-[#F8F9FB] text-[#0F1F2E] flex">
      {/* Sidebar */}
      <aside className="hidden lg:flex flex-col w-64 shrink-0 bg-white border-l border-[#DCE3EC] sticky top-0 h-screen">
        <div className="h-16 px-6 flex items-center border-b border-[#DCE3EC]">
          <span className="font-display text-xl font-bold text-[#0F1F2E]">الجندي</span>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                tab === item.key
                  ? 'bg-[#EAF3F5] text-[#0C5E6B]'
                  : 'text-[#4D6073] hover:text-[#0F1F2E] hover:bg-[#F1F4F8]'
              }`}
            >
              <span className="flex items-center gap-3 min-w-0">
                {item.icon}
                <span className="truncate">{item.label}</span>
              </span>
              {Boolean(item.count && item.count > 0) && (
                <span className="font-mono text-xs font-semibold tabular-nums text-[#92560A]">
                  {item.count}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="p-4 border-t border-[#DCE3EC] space-y-2.5">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#0F1F2E] truncate">{user.full_name}</div>
            <div className="text-xs text-[#4D6073] truncate">
              {user.has_bound_device ? 'البصمة مرتبطة بالجهاز الأول' : 'البصمة غير مفعلة بعد'}
            </div>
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

      {/* Mobile Drawer */}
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
                  className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg text-sm font-medium ${
                    tab === item.key ? 'bg-[#EAF3F5] text-[#0C5E6B]' : 'text-[#4D6073]'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                </button>
              ))}
            </nav>
            <div className="p-4 border-t border-[#DCE3EC]">
              <button
                type="button"
                onClick={onLogout}
                className="w-full py-2 text-xs font-medium text-[#A6292E] border border-[#E5B8BE] rounded-lg"
              >
                تسجيل الخروج
              </button>
            </div>
          </div>
          <div className="flex-1 bg-[#0F1F2E]/40" onClick={() => setMobileMenu(false)} />
        </div>
      )}

      {/* Workspace */}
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
            <span className="text-sm font-semibold text-[#0F1F2E] truncate">
              لوحة المعلم / {navItems.find((n) => n.key === tab)?.label}
            </span>
          </div>

          <a
            href="/api/system/export-zip"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#0F1F2E] border border-[#DCE3EC] rounded-lg hover:bg-[#F1F4F8] whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>تحميل الحزمة (ZIP)</span>
          </a>
        </header>

        <main className="p-4 sm:p-8 max-w-6xl w-full mx-auto space-y-6">
          {feedback && (
            <div
              className={`p-3.5 rounded-lg border text-xs font-medium ${
                feedback.kind === 'ok'
                  ? 'bg-[#EAF5F0] border-[#B7DEC9] text-[#116B45]'
                  : 'bg-[#FBECEE] border-[#E5B8BE] text-[#A6292E]'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {/* OVERVIEW */}
          {tab === 'overview' && (
            <div className="space-y-6">
              {!user.has_bound_device && (
                <div className="p-5 bg-[#FAF2E5] border border-[#E7D0A7] rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h2 className="text-sm font-semibold text-[#92560A]">
                      خطوة أمان مطلوبة: اربط بصمة وجه المعلم بهذا الجهاز
                    </h2>
                    <p className="text-xs text-[#92560A]/90 mt-1">
                      تظل عمليات تغيير كلمات المرور واستعادتها مغلقة تمامًا حتى تُفعّل بصمة WebAuthn من جهازك الأول.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab('security')}
                    className="px-4 py-2 text-xs font-medium text-white bg-[#92560A] rounded-lg hover:opacity-90 whitespace-nowrap shrink-0"
                  >
                    إعداد البصمة الآن
                  </button>
                </div>
              )}

              {Boolean(overview?.extra_attempt_requests_pending && overview.extra_attempt_requests_pending > 0) && (
                <div className="p-4 bg-[#EAF3F5] border border-[#BFD9DF] rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs text-[#0C5E6B] font-medium">
                    يوجد <span className="font-mono font-bold tabular-nums">{overview?.extra_attempt_requests_pending}</span> طلب محاولة إضافية بانتظار موافقتك.
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab('extra_attempts')}
                    className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#0C5E6B] rounded-lg hover:bg-[#084852] whitespace-nowrap shrink-0"
                  >
                    مراجعة الطلبات
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-[#DCE3EC] rounded-xl">
                {[
                  { label: 'إجمالي الطلاب', value: overview?.students_total ?? 0, sub: `${overview?.students_active ?? 0} نشط` },
                  { label: 'الامتحانات', value: overview?.exams_total ?? 0, sub: `${overview?.exams_published ?? 0} منشور` },
                  { label: 'بانتظار التصحيح', value: overview?.attempts_pending_grading ?? 0, sub: `من ${overview?.attempts_total ?? 0} محاولة` },
                  { label: 'طلبات كلمات المرور', value: overview?.password_requests_pending ?? 0, sub: 'تتطلب تحقق البصمة' },
                ].map((k, idx) => (
                  <div
                    key={k.label}
                    className={`p-5 ${idx > 0 ? 'lg:border-r lg:border-[#DCE3EC]' : ''} ${idx % 2 === 1 ? 'border-r border-[#DCE3EC]' : ''} ${idx >= 2 ? 'border-t border-[#DCE3EC] lg:border-t-0' : ''}`}
                  >
                    <div className="text-xs text-[#4D6073]">{k.label}</div>
                    <div className="mt-1 font-mono text-2xl font-bold text-[#0F1F2E] tabular-nums">{k.value}</div>
                    <div className="text-xs text-[#6C7F92] mt-0.5">{k.sub}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <section className="lg:col-span-7 bg-white border border-[#DCE3EC] rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#DCE3EC] flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[#0F1F2E]">أحدث محاولات الطلاب</h2>
                    <button type="button" onClick={() => setTab('grading')} className="text-xs text-[#0C5E6B] hover:underline">
                      فتح التصحيح
                    </button>
                  </div>
                  {overview && overview.recent_attempts.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-right">
                        <thead className="bg-[#F8F9FB] border-b border-[#DCE3EC] text-[#4D6073]">
                          <tr>
                            <th className="py-2.5 px-4 font-medium">الطالب</th>
                            <th className="py-2.5 px-4 font-medium">الامتحان</th>
                            <th className="py-2.5 px-4 font-medium">الدرجة</th>
                            <th className="py-2.5 px-4 font-medium">الحالة</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#DCE3EC]">
                          {overview.recent_attempts.map((a) => (
                            <tr key={a.id} className="hover:bg-[#F8F9FB]">
                              <td className="py-2.5 px-4 font-medium text-[#0F1F2E]">{a.student_name}</td>
                              <td className="py-2.5 px-4 text-[#4D6073]">{a.exam_title}</td>
                              <td className="py-2.5 px-4 font-mono tabular-nums">
                                {a.score_earned} / {a.score_total}
                              </td>
                              <td className="py-2.5 px-4">
                                {a.needs_manual_grading ? (
                                  <span className="text-[#92560A] font-medium">يحتاج تصحيحًا</span>
                                ) : a.status === 'graded' ? (
                                  <span className="text-[#116B45]">مصحح ({a.percentage}%)</span>
                                ) : (
                                  <span className="text-[#4D6073]">قيد الأداء</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="p-8 text-center text-xs text-[#4D6073]">
                      لا توجد محاولات طلاب بعد. ابدأ بإنشاء امتحان ونشره لصف دراسي.
                    </div>
                  )}
                </section>

                <section className="lg:col-span-5 bg-white border border-[#DCE3EC] rounded-xl p-5 space-y-4">
                  <h2 className="text-sm font-semibold text-[#0F1F2E]">توزيع الطلاب حسب الصفوف</h2>
                  {overview && overview.grade_distribution.length > 0 ? (
                    <div className="space-y-3">
                      {overview.grade_distribution.map((g) => (
                        <div key={g.grade_id} className="flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <div className="font-medium text-[#0F1F2E] truncate">{g.grade_name_ar}</div>
                            <div className="text-[#6C7F92]">{g.track_ar}</div>
                          </div>
                          <span className="font-mono font-semibold text-[#0C5E6B] tabular-nums">
                            {g.student_count} طالب
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[#4D6073]">سيظهر توزيع الطلاب فور تسجيل أول طالب في المنصة.</p>
                  )}
                </section>
              </div>
            </div>
          )}

          {/* STUDENT PERFORMANCE MONITORING */}
          {tab === 'monitoring' && (
            <StudentMonitoringView
              grades={grades}
              exams={exams}
              onInspectAttempt={(attemptId) => {
                setTab('grading');
                openGradingAttempt(attemptId);
              }}
              onNotify={notify}
              onDataChanged={loadAll}
            />
          )}

          {/* EXAMS & QUESTIONS */}
          {tab === 'exams' && (
            <div className="space-y-6">
              {!activeExam ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <h1 className="font-display text-xl font-bold text-[#0F1F2E]">الامتحانات</h1>
                      <p className="text-xs text-[#4D6073] mt-0.5">أنشئ الامتحانات وحدد الصفوف المستهدفة وأضف الأسئلة والصور.</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        resetExamForm();
                        setExamFormOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg whitespace-nowrap"
                    >
                      <Plus className="w-4 h-4" />
                      <span>امتحان جديد</span>
                    </button>
                  </div>

                  {exams.length === 0 ? (
                    <div className="p-12 text-center bg-white border border-[#DCE3EC] rounded-xl space-y-3">
                      <p className="text-sm text-[#4D6073]">لا توجد امتحانات بعد.</p>
                      <button
                        type="button"
                        onClick={() => {
                          resetExamForm();
                          setExamFormOpen(true);
                        }}
                        className="px-4 py-2 text-xs font-medium text-white bg-[#0C5E6B] rounded-lg"
                      >
                        إنشاء أول امتحان
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {exams.map((exam) => (
                        <article key={exam.id} className="bg-white border border-[#DCE3EC] rounded-xl p-5 flex flex-col justify-between gap-4">
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-3 text-xs">
                              <span className="text-[#4D6073]">
                                {exam.exam_kind === 'homework' ? 'واجب' : 'امتحان'} · {exam.subject} · {exam.duration_minutes} دقيقة
                              </span>
                              <span
                                className={`font-medium ${
                                  exam.status === 'published'
                                    ? 'text-[#116B45]'
                                    : exam.status === 'archived'
                                      ? 'text-[#6C7F92]'
                                      : 'text-[#92560A]'
                                }`}
                              >
                                {exam.status === 'published' ? 'منشور' : exam.status === 'archived' ? 'مؤرشف' : 'مسودة'}
                              </span>
                            </div>
                            <h3 className="text-base font-semibold text-[#0F1F2E]">{exam.title}</h3>
                            <p className="text-xs text-[#6C7F92] tabular-nums">
                              {exam.question_count ?? 0} سؤال · {exam.total_points ?? 0} درجة · {exam.attempt_count ?? 0} محاولة
                            </p>
                            {exam.grades && exam.grades.length > 0 && (
                              <p className="text-xs text-[#4D6073] truncate">
                                الصفوف: {exam.grades.map((g) => g.name_ar).join('، ')}
                              </p>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[#DCE3EC]">
                            <button
                              type="button"
                              onClick={() => openExamDetails(exam.id)}
                              className="px-3 py-1.5 text-xs font-medium text-white bg-[#0C5E6B] rounded-lg hover:bg-[#084852]"
                            >
                              إدارة الأسئلة
                            </button>
                            {exam.status !== 'published' ? (
                              <button
                                type="button"
                                onClick={() => handleToggleExamStatus(exam, 'published')}
                                className="px-3 py-1.5 text-xs font-medium text-[#116B45] border border-[#B7DEC9] rounded-lg hover:bg-[#EAF5F0]"
                              >
                                نشر
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleToggleExamStatus(exam, 'draft')}
                                className="px-3 py-1.5 text-xs font-medium text-[#92560A] border border-[#E7D0A7] rounded-lg hover:bg-[#FAF2E5]"
                              >
                                إرجاع لمسودة
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setEditingExamId(exam.id);
                                setExamForm({
                                  title: exam.title,
                                  description: exam.description,
                                  subject: exam.subject,
                                  exam_kind: exam.exam_kind === 'homework' ? 'homework' : 'exam',
                                  duration_minutes: exam.duration_minutes,
                                  pass_percent: exam.pass_percent,
                                  max_attempts: exam.max_attempts,
                                  shuffle_questions: exam.shuffle_questions,
                                  shuffle_options: exam.shuffle_options,
                                  show_results_mode: exam.show_results_mode,
                                  allow_review: exam.allow_review,
                                  status: exam.status,
                                  opens_at: exam.opens_at ? exam.opens_at.slice(0, 16) : '',
                                  closes_at: exam.closes_at ? exam.closes_at.slice(0, 16) : '',
                                  grade_ids: exam.grade_ids,
                                });
                                setExamFormOpen(true);
                              }}
                              className="px-2.5 py-1.5 text-xs text-[#4D6073] border border-[#DCE3EC] rounded-lg hover:bg-[#F1F4F8]"
                            >
                              تعديل
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDuplicateExam(exam.id)}
                              title="نسخ الامتحان"
                              className="p-1.5 text-[#4D6073] border border-[#DCE3EC] rounded-lg hover:bg-[#F1F4F8]"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadAuthenticatedCsv(`/api/teacher/exams/${exam.id}/export-csv`, `gendy-${exam.id}.csv`)}
                              title="تصدير CSV"
                              className="p-1.5 text-[#4D6073] border border-[#DCE3EC] rounded-lg hover:bg-[#F1F4F8]"
                            >
                              <FileSpreadsheet className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteExam(exam.id)}
                              title="حذف الامتحان"
                              className="p-1.5 text-[#A6292E] border border-[#E5B8BE] rounded-lg hover:bg-[#FBECEE] mr-auto"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div className="space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <button
                        type="button"
                        onClick={() => setActiveExam(null)}
                        className="text-xs font-medium text-[#0C5E6B] hover:underline mb-1"
                      >
                        العودة إلى قائمة الامتحانات
                      </button>
                      <h2 className="font-display text-xl font-bold text-[#0F1F2E]">{activeExam.title}</h2>
                      <p className="text-xs text-[#4D6073] mt-0.5 tabular-nums">
                        {activeExam.subject} · {examQuestions.length} سؤال · إجمالي الدرجات:{' '}
                        {examQuestions.reduce((acc, q) => acc + Number(q.points), 0)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {activeExam.status !== 'published' ? (
                        <button
                          type="button"
                          onClick={() => handleToggleExamStatus(activeExam, 'published')}
                          className="px-4 py-2 text-xs font-medium text-white bg-[#116B45] rounded-lg hover:opacity-90"
                        >
                          نشر الامتحان للطلاب
                        </button>
                      ) : (
                        <span className="text-xs font-semibold text-[#116B45]">منشور ومتاح للطلاب</span>
                      )}
                    </div>
                  </div>

                  {/* Add / Edit Question Form */}
                  <form
                    id="question-editor-form"
                    onSubmit={handleAddQuestion}
                    className="bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-4"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="text-base font-semibold text-[#0F1F2E]">
                        {editingQuestionId ? 'تعديل السؤال المحدد' : 'إضافة سؤال جديد'}
                      </h3>
                      {editingQuestionId && (
                        <button
                          type="button"
                          onClick={() => resetQuestionForm(qForm.question_type)}
                          className="text-xs text-[#4D6073] hover:text-[#0F1F2E] underline"
                        >
                          إلغاء التعديل
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-[#4D6073] mb-1">نوع السؤال</label>
                        <select
                          value={qForm.question_type}
                          disabled={Boolean(editingQuestionId)}
                          onChange={(e) => {
                            const t = e.target.value as QuestionType;
                            setQForm((prev) => ({
                              ...prev,
                              question_type: t,
                              auto_grade: t !== 'essay',
                              correct_answer: t === 'true_false' ? 'true' : t === 'mcq' ? 'opt_1' : '',
                            }));
                          }}
                          className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm disabled:bg-[#F1F4F8] disabled:text-[#6C7F92]"
                        >
                          <option value="mcq">اختيار من متعدد</option>
                          <option value="true_false">صواب أو خطأ</option>
                          <option value="short_answer">إجابة قصيرة</option>
                          <option value="essay">مقالي (تصحيح يدوي)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[#4D6073] mb-1">الدرجة</label>
                        <input
                          type="number"
                          step="0.25"
                          min="0.25"
                          required
                          value={qForm.points}
                          onChange={(e) => setQForm((prev) => ({ ...prev, points: Number(e.target.value) }))}
                          className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[#4D6073] mb-1">إرفاق صورة / PDF (R2)</label>
                        <label className="flex items-center justify-center gap-2 h-10 px-3 rounded-lg border border-dashed border-[#C4CFDD] text-xs text-[#4D6073] cursor-pointer hover:bg-[#F8F9FB]">
                          <ImagePlus className="w-4 h-4" />
                          <span>{uploadingImage ? 'جارٍ الرفع...' : qForm.image_key ? 'تغيير المرفق' : 'اختيار ملف'}</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleUploadImage(file);
                            }}
                          />
                        </label>
                      </div>
                    </div>

                    {qForm.image_url && (
                      <div className="flex items-center gap-3 p-2 bg-[#F8F9FB] rounded-lg border border-[#DCE3EC]">
                        <SafeImage src={qForm.image_url} alt="معاينة مرفق السؤال" className="w-20 h-16 object-cover rounded" />
                        <button
                          type="button"
                          onClick={() => setQForm((prev) => ({ ...prev, image_key: null, image_url: null }))}
                          className="text-xs text-[#A6292E] hover:underline"
                        >
                          إزالة الصورة
                        </button>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium text-[#4D6073] mb-1">نص السؤال</label>
                      <textarea
                        rows={3}
                        required
                        value={qForm.prompt}
                        onChange={(e) => setQForm((prev) => ({ ...prev, prompt: e.target.value }))}
                        placeholder="اكتب نص السؤال بوضوح..."
                        className="w-full p-3 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                      />
                    </div>

                    {qForm.question_type === 'mcq' && (
                      <div className="space-y-2">
                        <div className="text-xs font-medium text-[#4D6073]">الخيارات (حدد الإجابة الصحيحة)</div>
                        {qForm.options.map((opt, idx) => (
                          <div key={opt.id} className="flex items-center gap-2">
                            <input
                              type="radio"
                              name="mcq_correct"
                              checked={qForm.correct_answer === opt.id}
                              onChange={() => setQForm((prev) => ({ ...prev, correct_answer: opt.id }))}
                              className="accent-[#0C5E6B]"
                            />
                            <input
                              type="text"
                              value={opt.text}
                              onChange={(e) => {
                                const next = [...qForm.options];
                                next[idx] = { ...next[idx], text: e.target.value };
                                setQForm((prev) => ({ ...prev, options: next }));
                              }}
                              placeholder={`الخيار ${idx + 1}`}
                              className="flex-1 h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {qForm.question_type === 'true_false' && (
                      <div className="flex items-center gap-6 text-sm">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="tf_correct"
                            checked={qForm.correct_answer === 'true'}
                            onChange={() => setQForm((prev) => ({ ...prev, correct_answer: 'true' }))}
                            className="accent-[#0C5E6B]"
                          />
                          <span>صواب</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="tf_correct"
                            checked={qForm.correct_answer === 'false'}
                            onChange={() => setQForm((prev) => ({ ...prev, correct_answer: 'false' }))}
                            className="accent-[#0C5E6B]"
                          />
                          <span>خطأ</span>
                        </label>
                      </div>
                    )}

                    {qForm.question_type === 'short_answer' && (
                      <div>
                        <label className="block text-xs font-medium text-[#4D6073] mb-1">
                          الإجابات المقبولة للتصحيح الآلي (افصل بـ | بين البدائل، أو اتركها فارغة للتصحيح اليدوي)
                        </label>
                        <input
                          type="text"
                          value={qForm.correct_answer}
                          onChange={(e) => setQForm((prev) => ({ ...prev, correct_answer: e.target.value }))}
                          placeholder="مثال: القاهرة|القاهره"
                          className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                        />
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium text-[#4D6073] mb-1">توضيح الإجابة بعد التسليم (اختياري)</label>
                      <input
                        type="text"
                        value={qForm.explanation}
                        onChange={(e) => setQForm((prev) => ({ ...prev, explanation: e.target.value }))}
                        className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                      />
                    </div>

                    <div className="flex justify-end gap-2">
                      {editingQuestionId && (
                        <button
                          type="button"
                          onClick={() => resetQuestionForm(qForm.question_type)}
                          className="px-4 py-2 text-sm text-[#4D6073] border border-[#DCE3EC] hover:bg-[#F1F4F8] rounded-lg"
                        >
                          إلغاء
                        </button>
                      )}
                      <button
                        type="submit"
                        className="px-5 py-2 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg"
                      >
                        {editingQuestionId ? 'حفظ تعديلات السؤال' : 'إضافة السؤال'}
                      </button>
                    </div>
                  </form>

                  {/* Existing Questions */}
                  <div className="space-y-3">
                    <h3 className="text-base font-semibold text-[#0F1F2E]">الأسئلة المضافة ({examQuestions.length})</h3>
                    {examQuestions.length === 0 ? (
                      <div className="p-8 text-center bg-white border border-[#DCE3EC] rounded-xl text-xs text-[#4D6073]">
                        لم تضف أي أسئلة بعد. أضف سؤالًا واحدًا على الأقل لتتمكن من نشر الامتحان.
                      </div>
                    ) : (
                      examQuestions.map((q, idx) => (
                        <article
                          key={q.id}
                          className={`bg-white border rounded-xl p-5 space-y-2.5 ${
                            editingQuestionId === q.id ? 'border-[#0C5E6B]' : 'border-[#DCE3EC]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-4 text-xs">
                            <span className="font-semibold text-[#0C5E6B] tabular-nums">
                              س{idx + 1} ·{' '}
                              {q.question_type === 'mcq' && 'اختيار من متعدد'}
                              {q.question_type === 'true_false' && 'صواب أو خطأ'}
                              {q.question_type === 'short_answer' && 'إجابة قصيرة'}
                              {q.question_type === 'essay' && 'مقالي'}
                              {' · '}
                              {q.points} درجة
                            </span>
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => handleEditQuestion(q)}
                                className="inline-flex items-center gap-1 text-[#0C5E6B] hover:underline"
                              >
                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>تعديل</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteQuestion(q.id)}
                                className="text-[#A6292E] hover:underline"
                              >
                                حذف
                              </button>
                            </div>
                          </div>
                          <p className="text-sm font-medium text-[#0F1F2E] whitespace-pre-wrap">{q.prompt}</p>
                          {q.image_url && (
                            <SafeImage src={q.image_url} alt={`صورة سؤال ${idx + 1}`} className="max-h-48 rounded-lg border border-[#DCE3EC] object-contain" />
                          )}
                          {q.options.length > 0 && (
                            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs pt-1">
                              {q.options.map((o) => (
                                <li
                                  key={o.id}
                                  className={`px-3 py-1.5 rounded border ${
                                    q.correct_answer === o.id
                                      ? 'bg-[#EAF5F0] border-[#B7DEC9] text-[#116B45] font-medium'
                                      : 'bg-[#F8F9FB] border-[#DCE3EC] text-[#4D6073]'
                                  }`}
                                >
                                  {o.text}
                                </li>
                              ))}
                            </ul>
                          )}
                        </article>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* GRADING & ATTEMPTS */}
          {tab === 'grading' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-display text-xl font-bold text-[#0F1F2E]">التصحيح وإدارة المحاولات</h1>
                <div className="flex items-center gap-2">
                  <select
                    value={selectedGradingExamId}
                    onChange={(e) => {
                      setSelectedGradingExamId(e.target.value);
                      setGradingAttempt(null);
                    }}
                    className="h-10 px-3 rounded-lg border border-[#DCE3EC] bg-white text-sm"
                  >
                    <option value="">اختر الامتحان...</option>
                    {exams.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.title} ({e.attempt_count ?? 0})
                      </option>
                    ))}
                  </select>
                  {selectedGradingExamId && (
                    <button
                      type="button"
                      onClick={() => downloadAuthenticatedCsv(`/api/teacher/exams/${selectedGradingExamId}/export-csv`, `gendy-results-${selectedGradingExamId}.csv`)}
                      className="inline-flex items-center gap-1.5 h-10 px-3 text-xs font-medium bg-white border border-[#DCE3EC] rounded-lg hover:bg-[#F1F4F8] whitespace-nowrap"
                    >
                      <FileSpreadsheet className="w-4 h-4" />
                      <span>تصدير CSV</span>
                    </button>
                  )}
                </div>
              </div>

              {!gradingAttempt ? (
                <div className="bg-white border border-[#DCE3EC] rounded-xl overflow-x-auto">
                  {examAttempts.length === 0 ? (
                    <div className="p-10 text-center text-sm text-[#4D6073]">
                      لا توجد محاولات مسجّلة لهذا الامتحان بعد.
                    </div>
                  ) : (
                    <table className="w-full text-sm text-right">
                      <thead className="bg-[#F8F9FB] border-b border-[#DCE3EC] text-xs text-[#4D6073]">
                        <tr>
                          <th className="py-3 px-4 font-medium">الطالب</th>
                          <th className="py-3 px-4 font-medium">الصف</th>
                          <th className="py-3 px-4 font-medium">محاولة</th>
                          <th className="py-3 px-4 font-medium">وقت الدخول</th>
                          <th className="py-3 px-4 font-medium">وقت التسليم</th>
                          <th className="py-3 px-4 font-medium">الحالة</th>
                          <th className="py-3 px-4 font-medium">الدرجة</th>
                          <th className="py-3 px-4 font-medium">إجراءات</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#DCE3EC]">
                        {examAttempts.map((a) => (
                          <tr key={a.id} className="hover:bg-[#F8F9FB]">
                            <td className="py-3 px-4">
                              <div className="font-medium text-[#0F1F2E]">{a.student_name}</div>
                              <div className="text-xs text-[#6C7F92] font-mono" dir="ltr">{a.student_identifier}</div>
                            </td>
                            <td className="py-3 px-4 text-xs text-[#4D6073]">{a.grade_name_ar || '—'}</td>
                            <td className="py-3 px-4 font-mono tabular-nums">{a.attempt_number}</td>
                            <td className="py-3 px-4 text-xs text-[#4D6073] whitespace-nowrap tabular-nums">
                              {new Date(a.started_at).toLocaleString('ar-EG')}
                            </td>
                            <td className="py-3 px-4 text-xs text-[#4D6073] whitespace-nowrap tabular-nums">
                              {a.submitted_at ? new Date(a.submitted_at).toLocaleString('ar-EG') : '—'}
                            </td>
                            <td className="py-3 px-4 text-xs">
                              {a.status === 'in_progress' && <span className="text-[#92560A]">قيد الحل</span>}
                              {a.status === 'expired' && <span className="text-[#A6292E]">منتهية الوقت</span>}
                              {a.needs_manual_grading === 1 && a.status !== 'in_progress' && (
                                <span className="text-[#92560A] font-medium">يحتاج تصحيحًا يدويًا</span>
                              )}
                              {(a.status === 'graded' || a.status === 'submitted') && a.needs_manual_grading === 0 && (
                                <span className={a.passed === 1 ? 'text-[#116B45]' : 'text-[#A6292E]'}>
                                  {a.passed === 1 ? 'ناجح' : 'راسب'} ({a.percentage}%)
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                              {a.score_earned} / {a.score_total}
                            </td>
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => openGradingAttempt(a.id)}
                                  className="text-xs font-medium text-[#0C5E6B] hover:underline whitespace-nowrap"
                                >
                                  تصحيح / عرض
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleGrantExtraAttempt(selectedGradingExamId, a.student_id, a.student_name)}
                                  title="منح محاولة إضافية (+1)"
                                  className="px-1.5 py-0.5 text-[11px] font-medium text-[#0C5E6B] border border-[#BFD9DF] rounded hover:bg-[#EAF3F5] whitespace-nowrap"
                                >
                                  +1 محاولة
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleReopenAttempt(a.id)}
                                  title="إعادة فتح المحاولة"
                                  className="p-1 text-[#4D6073] hover:text-[#0C5E6B]"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteAttempt(a.id)}
                                  title="حذف المحاولة"
                                  className="p-1 text-[#A6292E]"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <button
                        type="button"
                        onClick={() => setGradingAttempt(null)}
                        className="text-xs font-medium text-[#0C5E6B] hover:underline mb-1"
                      >
                        العودة إلى قائمة المحاولات
                      </button>
                      <h2 className="text-lg font-bold text-[#0F1F2E]">
                        تصحيح ومراجعة إجابات: {gradingAttempt.student_name}
                      </h2>
                      <p className="text-xs text-[#4D6073] tabular-nums">
                        {gradingAttempt.exam_title} · الدرجة الحالية: {gradingAttempt.score_earned} / {gradingAttempt.score_total} ({gradingAttempt.percentage}%)
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleSaveGrading}
                      className="px-5 py-2 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg"
                    >
                      حفظ التصحيح
                    </button>
                  </div>

                  {(() => {
                    const fmtTime = (iso: string | null) =>
                      iso ? new Date(iso).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : '—';
                    const durationText = gradingAttempt.submitted_at
                      ? (() => {
                          const secs = Math.max(0, Math.round((Date.parse(gradingAttempt.submitted_at) - Date.parse(gradingAttempt.started_at)) / 1000));
                          const mins = Math.floor(secs / 60);
                          const rem = secs % 60;
                          return mins > 0 ? `${mins} د ${rem} ث` : `${rem} ث`;
                        })()
                      : 'جارٍ الحل';
                    const wrongNums: number[] = [];
                    const unansweredNums: number[] = [];
                    const correctNums: number[] = [];
                    gradingAttempt.questions.forEach((q, i) => {
                      const val = (q.answer?.answer_value ?? '').trim();
                      if (!val) {
                        unansweredNums.push(i + 1);
                      } else if (q.answer?.is_correct === true) {
                        correctNums.push(i + 1);
                      } else if (q.answer?.is_correct === false) {
                        wrongNums.push(i + 1);
                      }
                    });

                    return (
                      <section className="bg-white border border-[#DCE3EC] rounded-xl p-4 sm:p-5 space-y-3">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                          <div className="p-3 rounded-lg bg-[#F8F9FB] border border-[#E6ECF2]">
                            <div className="text-[#6C7F92] mb-1">وقت بدء الاختبار</div>
                            <div className="font-semibold text-[#0F1F2E] tabular-nums">{fmtTime(gradingAttempt.started_at)}</div>
                          </div>
                          <div className="p-3 rounded-lg bg-[#F8F9FB] border border-[#E6ECF2]">
                            <div className="text-[#6C7F92] mb-1">وقت التسليم</div>
                            <div className="font-semibold text-[#0F1F2E] tabular-nums">
                              {gradingAttempt.submitted_at ? fmtTime(gradingAttempt.submitted_at) : 'لم يُسلَّم بعد'}
                            </div>
                          </div>
                          <div className="p-3 rounded-lg bg-[#F8F9FB] border border-[#E6ECF2]">
                            <div className="text-[#6C7F92] mb-1">مدة الحل</div>
                            <div className="font-semibold text-[#0F1F2E] tabular-nums">{durationText}</div>
                          </div>
                          <div className="p-3 rounded-lg bg-[#F8F9FB] border border-[#E6ECF2]">
                            <div className="text-[#6C7F92] mb-1">النتيجة</div>
                            <div className="font-semibold text-[#0F1F2E] tabular-nums">
                              {gradingAttempt.score_earned} / {gradingAttempt.score_total} ({gradingAttempt.percentage}%)
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-x-6 gap-y-1.5 text-xs pt-1">
                          <span className="font-medium text-[#116B45] tabular-nums">
                            صحيح ({correctNums.length}){correctNums.length > 0 ? `: س${correctNums.join('، س')}` : ''}
                          </span>
                          <span className="font-medium text-[#A6292E] tabular-nums">
                            أخطأ في ({wrongNums.length}){wrongNums.length > 0 ? `: السؤال ${wrongNums.join('، ')}` : ' — لا يوجد'}
                          </span>
                          {unansweredNums.length > 0 && (
                            <span className="font-medium text-[#92560A] tabular-nums">
                              ترك دون إجابة ({unansweredNums.length}): السؤال {unansweredNums.join('، ')}
                            </span>
                          )}
                        </div>
                      </section>
                    );
                  })()}

                  {gradingAttempt.questions.map((q, idx) => {
                    const typeLabel =
                      q.question_type === 'mcq'
                        ? 'اختيار من متعدد'
                        : q.question_type === 'true_false'
                          ? 'صواب أو خطأ'
                          : q.question_type === 'short_answer'
                            ? 'إجابة قصيرة'
                            : 'مقالي (تصحيح يدوي)';
                    const formatVal = (rawVal: string | null | undefined) => {
                      const v = (rawVal ?? '').trim();
                      if (!v) return '';
                      if (q.question_type === 'mcq') {
                        return q.options.find((o) => o.id === v)?.text ?? v;
                      }
                      if (q.question_type === 'true_false') {
                        return v === 'true' ? 'صواب' : v === 'false' ? 'خطأ' : v;
                      }
                      return v;
                    };
                    const studentAns = formatVal(q.answer?.answer_value);
                    const correctAns = formatVal(q.correct_answer);
                    const isBlank = !studentAns;
                    const isRight = !isBlank && q.answer?.is_correct === true;
                    const isWrong = !isBlank && q.answer?.is_correct === false;
                    const cardBorder = isRight
                      ? 'border-[#B9E2CE]'
                      : isWrong
                        ? 'border-[#F1C1C3]'
                        : 'border-[#DCE3EC]';

                    return (
                    <article key={q.id} className={`bg-white border ${cardBorder} rounded-xl p-5 space-y-3`}>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[#0F1F2E]">السؤال {idx + 1} · {q.points} درجة</span>
                        <div className="flex items-center gap-3">
                          {isBlank ? (
                            <span className="font-semibold text-[#92560A]">لم تتم الإجابة</span>
                          ) : isRight ? (
                            <span className="font-semibold text-[#116B45]">إجابة صحيحة</span>
                          ) : isWrong ? (
                            <span className="font-semibold text-[#A6292E]">إجابة خاطئة</span>
                          ) : (
                            <span className="font-semibold text-[#4D6073]">بانتظار التصحيح</span>
                          )}
                          <span className="text-[#6C7F92]">{typeLabel}</span>
                        </div>
                      </div>
                      <p className="text-sm font-medium text-[#0F1F2E]">{q.prompt}</p>
                      <div className="p-3 bg-[#F8F9FB] rounded-lg border border-[#DCE3EC] text-sm space-y-2">
                        <div>
                          <div className="text-xs text-[#6C7F92] mb-1">إجابة الطالب</div>
                          <div className={`whitespace-pre-wrap ${isWrong ? 'text-[#A6292E] font-medium' : isRight ? 'text-[#116B45] font-medium' : 'text-[#4D6073]'}`}>
                            {studentAns || 'لم تتم الإجابة'}
                          </div>
                        </div>
                        {(isWrong || isBlank) && correctAns && (
                          <div className="pt-2 border-t border-[#E6ECF2]">
                            <div className="text-xs text-[#6C7F92] mb-0.5">الإجابة الصحيحة</div>
                            <div className="text-sm font-medium text-[#116B45]">{correctAns}</div>
                          </div>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-xs text-[#4D6073] mb-1">الدرجة الممنوحة (من {q.points})</label>
                          <input
                            type="number"
                            step="0.25"
                            min="0"
                            max={q.points}
                            value={gradeInputs[q.id]?.points ?? ''}
                            onChange={(e) =>
                              setGradeInputs((prev) => ({
                                ...prev,
                                [q.id]: { points: e.target.value, comment: prev[q.id]?.comment ?? '' },
                              }))
                            }
                            className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm font-mono tabular-nums"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-xs text-[#4D6073] mb-1">تعليق المعلم على الإجابة</label>
                          <input
                            type="text"
                            value={gradeInputs[q.id]?.comment ?? ''}
                            onChange={(e) =>
                              setGradeInputs((prev) => ({
                                ...prev,
                                [q.id]: { points: prev[q.id]?.points ?? '', comment: e.target.value },
                              }))
                            }
                            className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                          />
                        </div>
                      </div>
                    </article>
                    );
                  })}

                  <div className="bg-white border border-[#DCE3EC] rounded-xl p-5 space-y-2">
                    <label className="block text-xs font-semibold text-[#0F1F2E]">ملاحظة عامة للطالب</label>
                    <textarea
                      rows={3}
                      value={attemptFeedback}
                      onChange={(e) => setAttemptFeedback(e.target.value)}
                      className="w-full p-3 rounded-lg border border-[#DCE3EC] text-sm"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STUDENTS */}
          {tab === 'students' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-display text-xl font-bold text-[#0F1F2E]">إدارة الطلاب</h1>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="search"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="بحث بالاسم أو الهاتف..."
                    className="h-10 px-3 rounded-lg border border-[#DCE3EC] bg-white text-sm"
                  />
                  <select
                    value={studentGradeFilter}
                    onChange={(e) => setStudentGradeFilter(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#DCE3EC] bg-white text-sm"
                  >
                    <option value="">جميع الصفوف</option>
                    {grades.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name_ar}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="bg-white border border-[#DCE3EC] rounded-xl overflow-x-auto">
                {students.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[#4D6073]">
                    لا يوجد طلاب مطابقون للبحث حاليًا.
                  </div>
                ) : (
                  <table className="w-full text-sm text-right">
                    <thead className="bg-[#F8F9FB] border-b border-[#DCE3EC] text-xs text-[#4D6073]">
                      <tr>
                        <th className="py-3 px-4 font-medium">الطالب</th>
                        <th className="py-3 px-4 font-medium">الصف الدراسي</th>
                        <th className="py-3 px-4 font-medium">التسجيل / آخر دخول</th>
                        <th className="py-3 px-4 font-medium">المحاولات</th>
                        <th className="py-3 px-4 font-medium">الحالة</th>
                        <th className="py-3 px-4 font-medium">إجراءات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DCE3EC]">
                      {students.map((st) => (
                        <tr key={st.id} className="hover:bg-[#F8F9FB]">
                          <td className="py-3 px-4">
                            <div className="font-medium text-[#0F1F2E]">{st.full_name}</div>
                            <div className="text-xs text-[#6C7F92] font-mono" dir="ltr">{st.identifier}</div>
                          </td>
                          <td className="py-3 px-4 text-xs">
                            <select
                              value={st.grade_id || ''}
                              onChange={(e) => {
                                if (e.target.value) handleChangeStudentGrade(st.id, e.target.value);
                              }}
                              aria-label={`تغيير الصف للطالب ${st.full_name}`}
                              className="h-8 px-2 rounded-lg border border-[#DCE3EC] bg-white text-xs text-[#0F1F2E] max-w-[200px]"
                            >
                              {!st.grade_id && <option value="">غير محدد</option>}
                              {grades.map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.name_ar}
                                </option>
                              ))}
                            </select>
                            <div className="text-[#6C7F92] mt-0.5">{st.track_ar || ''}</div>
                          </td>
                          <td className="py-3 px-4 text-xs text-[#4D6073] whitespace-nowrap tabular-nums">
                            <div>التسجيل: {new Date(st.created_at).toLocaleDateString('ar-EG')}</div>
                            <div className="text-[#6C7F92]">
                              آخر دخول: {st.last_login_at ? new Date(st.last_login_at).toLocaleString('ar-EG') : 'لم يسجّل بعد'}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums">{st.attempts_count}</td>
                          <td className="py-3 px-4 text-xs">
                            <span className={st.status === 'active' ? 'text-[#116B45]' : 'text-[#A6292E]'}>
                              {st.status === 'active' ? 'نشط' : 'معلق'}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-wrap items-center gap-3 text-xs">
                              <button
                                type="button"
                                onClick={() => handleOpenStudentHistory(st)}
                                className="inline-flex items-center gap-1 font-medium text-[#0F1F2E] hover:text-[#0C5E6B] hover:underline whitespace-nowrap"
                              >
                                <History className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>السجل</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setModalNewPassword('');
                                  setBioModal({
                                    open: true,
                                    title: `تغيير كلمة مرور الطالب: ${st.full_name}`,
                                    description: 'يتطلب تغيير كلمة مرور أي طالب التحقق ببصمة وجه المعلم من الجهاز الأساسي المرتبط.',
                                    scope: 'reset_student_password',
                                    kind: 'student_pwd',
                                    targetId: st.id,
                                    targetName: st.full_name,
                                  });
                                }}
                                className="font-medium text-[#0C5E6B] hover:underline whitespace-nowrap"
                              >
                                تعيين كلمة مرور
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleStudentStatus(st)}
                                className="text-[#4D6073] hover:text-[#A6292E] whitespace-nowrap"
                              >
                                {st.status === 'active' ? 'تعليق' : 'تفعيل'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* PASSWORD RESET REQUESTS */}
          {tab === 'requests' && (
            <div className="space-y-4">
              <div>
                <h1 className="font-display text-xl font-bold text-[#0F1F2E]">طلبات تغيير كلمات المرور</h1>
                <p className="text-xs text-[#4D6073] mt-1">لا يُقبل أي طلب إلا بعد التحقق الحيوي عبر WebAuthn من جهاز المعلم المرتبط.</p>
              </div>
              <div className="bg-white border border-[#DCE3EC] rounded-xl divide-y divide-[#DCE3EC]">
                {requests.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[#4D6073]">لا توجد طلبات تغيير كلمات مرور حاليًا.</div>
                ) : (
                  requests.map((r) => (
                    <div key={r.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="text-sm font-semibold text-[#0F1F2E]">
                          {r.student_name}{' '}
                          <span className="font-mono text-xs text-[#6C7F92]" dir="ltr">({r.student_identifier})</span>
                        </div>
                        <div className="text-xs text-[#4D6073]">
                          {r.grade_name_ar || 'طالب'} · {new Date(r.requested_at).toLocaleString('ar-EG')}
                        </div>
                        {r.reason && <p className="text-xs text-[#4D6073]">{r.reason}</p>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {r.status === 'pending' ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setModalNewPassword('');
                                setModalNote('');
                                setBioModal({
                                  open: true,
                                  title: `اعتماد طلب: ${r.student_name}`,
                                  description: 'أدخل كلمة المرور الجديدة للطالب، ثم صدّق على العملية ببصمة وجه المعلم.',
                                  scope: 'reset_student_password',
                                  kind: 'approve_req',
                                  targetId: r.id,
                                  targetName: r.student_name,
                                });
                              }}
                              className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#0C5E6B] rounded-lg hover:bg-[#084852]"
                            >
                              موافقة بالبصمة
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await apiFetch(`/api/teacher/password-requests/${r.id}/reject`, {
                                  method: 'POST',
                                  body: JSON.stringify({ note: 'تم الرفض من المعلم' }),
                                });
                                notify('ok', 'تم رفض الطلب');
                                loadAll();
                              }}
                              className="px-3.5 py-1.5 text-xs text-[#A6292E] border border-[#E5B8BE] rounded-lg hover:bg-[#FBECEE]"
                            >
                              رفض
                            </button>
                          </>
                        ) : (
                          <span className={`text-xs font-medium ${r.status === 'approved' ? 'text-[#116B45]' : 'text-[#A6292E]'}`}>
                            {r.status === 'approved' ? 'تم الاعتماد بالبصمة' : 'مرفوض'}
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* EXTRA ATTEMPT REQUESTS */}
          {tab === 'extra_attempts' && (
            <div className="space-y-4">
              <div>
                <h1 className="font-display text-xl font-bold text-[#0F1F2E]">طلبات المحاولات الإضافية</h1>
                <p className="text-xs text-[#4D6073] mt-1">
                  راجع طلبات الطلاب الذين استنفدوا محاولاتهم وحدد عدد المحاولات الإضافية الممنوحة لكل طالب.
                </p>
              </div>
              <div className="bg-white border border-[#DCE3EC] rounded-xl divide-y divide-[#DCE3EC]">
                {extraRequests.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[#4D6073]">
                    لا توجد طلبات محاولات إضافية حاليًا.
                  </div>
                ) : (
                  extraRequests.map((r) => (
                    <div key={r.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="text-sm font-semibold text-[#0F1F2E]">
                          {r.student_name}{' '}
                          <span className="font-mono text-xs text-[#6C7F92]" dir="ltr">({r.student_identifier})</span>
                        </div>
                        <div className="text-xs text-[#0C5E6B] font-medium">
                          الامتحان: {r.exam_title}
                        </div>
                        <div className="text-xs text-[#4D6073]">
                          {r.grade_name_ar || 'طالب'} · {new Date(r.requested_at).toLocaleString('ar-EG')}
                        </div>
                        {r.reason && <p className="text-xs text-[#4D6073] bg-[#F8F9FB] px-3 py-1.5 rounded border border-[#DCE3EC] mt-1">{r.reason}</p>}
                        {r.resolution_note && r.status !== 'pending' && (
                          <p className="text-xs text-[#6C7F92]">ملاحظة المعلم: {r.resolution_note}</p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {r.status === 'pending' ? (
                          <>
                            <div className="flex items-center gap-1.5 text-xs">
                              <label className="text-[#4D6073]" htmlFor={`grant-${r.id}`}>عدد المحاولات:</label>
                              <input
                                id={`grant-${r.id}`}
                                type="number"
                                min={1}
                                max={10}
                                value={extraGrantCounts[r.id] ?? 1}
                                onChange={(e) =>
                                  setExtraGrantCounts((prev) => ({
                                    ...prev,
                                    [r.id]: Number(e.target.value),
                                  }))
                                }
                                className="w-16 h-8 px-2 rounded-lg border border-[#DCE3EC] font-mono text-center"
                              />
                            </div>
                            <input
                              type="text"
                              placeholder="ملاحظة للطالب (اختياري)"
                              value={extraNotes[r.id] ?? ''}
                              onChange={(e) =>
                                setExtraNotes((prev) => ({ ...prev, [r.id]: e.target.value }))
                              }
                              className="h-8 px-2.5 rounded-lg border border-[#DCE3EC] text-xs w-44"
                            />
                            <button
                              type="button"
                              onClick={() => handleApproveExtraRequest(r)}
                              className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#0C5E6B] rounded-lg hover:bg-[#084852]"
                            >
                              موافقة
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRejectExtraRequest(r)}
                              className="px-3.5 py-1.5 text-xs text-[#A6292E] border border-[#E5B8BE] rounded-lg hover:bg-[#FBECEE]"
                            >
                              رفض
                            </button>
                          </>
                        ) : (
                          <span className={`text-xs font-medium ${r.status === 'approved' ? 'text-[#116B45]' : 'text-[#A6292E]'}`}>
                            {r.status === 'approved' ? `تمت الموافقة (+${r.granted_count})` : 'مرفوض'}
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* ANNOUNCEMENTS */}
          {tab === 'announcements' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <form onSubmit={handleCreateAnnouncement} className="lg:col-span-5 bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-4">
                <h2 className="text-base font-semibold text-[#0F1F2E]">نشر تنبيه جديد للطلاب</h2>
                <div>
                  <label className="block text-xs font-medium text-[#4D6073] mb-1">العنوان</label>
                  <input
                    type="text"
                    required
                    value={annTitle}
                    onChange={(e) => setAnnTitle(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#4D6073] mb-1">الصف المستهدف</label>
                  <select
                    value={annGradeId}
                    onChange={(e) => setAnnGradeId(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                  >
                    <option value="">جميع الصفوف</option>
                    {grades.map((g) => (
                      <option key={g.id} value={g.id}>{g.name_ar}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#4D6073] mb-1">النص</label>
                  <textarea
                    rows={4}
                    required
                    value={annBody}
                    onChange={(e) => setAnnBody(e.target.value)}
                    className="w-full p-3 rounded-lg border border-[#DCE3EC] text-sm"
                  />
                </div>
                <button type="submit" className="w-full h-10 text-sm font-medium text-white bg-[#0C5E6B] rounded-lg hover:bg-[#084852]">
                  نشر التنبيه
                </button>
              </form>

              <div className="lg:col-span-7 bg-white border border-[#DCE3EC] rounded-xl divide-y divide-[#DCE3EC]">
                {announcements.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[#4D6073]">لا توجد تنبيهات منشورة بعد.</div>
                ) : (
                  announcements.map((a) => (
                    <div key={a.id} className="p-5 space-y-1.5">
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <h3 className="text-sm font-semibold text-[#0F1F2E]">{a.title}</h3>
                          <p className="text-xs text-[#6C7F92]">
                            {a.grade_name_ar || 'جميع الصفوف'} · {new Date(a.created_at).toLocaleDateString('ar-EG')}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/teacher/announcements/${a.id}`, { method: 'DELETE' });
                            loadAll();
                          }}
                          className="text-xs text-[#A6292E] hover:underline"
                        >
                          حذف
                        </button>
                      </div>
                      <p className="text-sm text-[#4D6073] whitespace-pre-wrap">{a.body}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* SECURITY & WEBAUTHN */}
          {tab === 'security' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <section className="lg:col-span-7 bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-5">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-lg bg-[#EAF3F5] text-[#0C5E6B] flex items-center justify-center shrink-0">
                      <Fingerprint className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-[#0F1F2E]">بصمة وجه المعلم وربط الجهاز الأول</h2>
                      <p className="text-xs leading-relaxed text-[#4D6073] mt-1">
                        عند تفعيل البصمة لأول مرة عبر WebAuthn يُقفل حساب المعلم على هذا الجهاز فقط، ولا يُسمح بتغيير أو استعادة أي كلمة مرور أو فك الربط إلا بعد التحقق التشفيري من الجهاز نفسه.
                      </p>
                    </div>
                  </div>

                  {supportInfo && !supportInfo.platformAvailable && (
                    <div className="p-3.5 rounded-lg bg-[#FAF2E5] border border-[#E7D0A7] text-xs leading-relaxed text-[#92560A]">
                      {supportInfo.reason}
                    </div>
                  )}

                  {user.has_bound_device ? (
                    <div className="p-4 rounded-lg bg-[#EAF5F0] border border-[#B7DEC9] space-y-3">
                      <div className="text-sm font-semibold text-[#116B45]">
                        الحساب مرتبط بالفعل بالجهاز الأساسي: {user.bound_device_label}
                      </div>
                      <div className="text-xs text-[#116B45]/90">
                        تاريخ الربط:{' '}
                        {user.bound_device_created_at
                          ? new Date(user.bound_device_created_at).toLocaleString('ar-EG')
                          : '—'}
                      </div>
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setModalNewPassword('');
                            setBioModal({
                              open: true,
                              title: 'تغيير كلمة مرور المعلم',
                              description: 'أدخل كلمة المرور الجديدة ثم تحقق ببصمة وجه المعلم من الجهاز المرتبط.',
                              scope: 'change_teacher_password',
                              kind: 'teacher_pwd',
                            });
                          }}
                          className="px-4 py-2 text-xs font-medium text-white bg-[#0C5E6B] rounded-lg hover:bg-[#084852]"
                        >
                          تغيير كلمة مرور المعلم بالبصمة
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setBioModal({
                              open: true,
                              title: 'إلغاء ربط الجهاز الأساسي',
                              description: 'يتطلب فك الربط التحقق من الجهاز الأول نفسه قبل السماح بربط جهاز بديل.',
                              scope: 'unbind_device',
                              kind: 'unbind',
                            })
                          }
                          className="px-4 py-2 text-xs font-medium text-[#A6292E] border border-[#E5B8BE] bg-white rounded-lg hover:bg-[#FBECEE]"
                        >
                          فك ربط الجهاز (يتطلب البصمة)
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3 pt-2 border-t border-[#DCE3EC]">
                      <label className="block text-xs font-medium text-[#4D6073]">اسم مميّز للجهاز الأساسي</label>
                      <input
                        type="text"
                        value={deviceLabel}
                        onChange={(e) => setDeviceLabel(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                      />
                      <button
                        type="button"
                        disabled={enrollBusy}
                        onClick={handleEnrollBiometric}
                        className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] disabled:opacity-60 rounded-lg"
                      >
                        <Fingerprint className="w-4 h-4" />
                        <span>{enrollBusy ? 'جارٍ تسجيل البصمة...' : 'تسجيل وربط بصمة هذا الجهاز'}</span>
                      </button>
                    </div>
                  )}
                </section>

                <section className="lg:col-span-5 bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-4">
                  <h2 className="text-base font-semibold text-[#0F1F2E]">تنزيل مشروع النشر والنسخ الاحتياطي</h2>
                  <p className="text-xs leading-relaxed text-[#4D6073]">
                    يحتوي ملف ZIP على كامل ملفات المنصة الجاهزة لـ Cloudflare Pages/D1/R2 بدون أسرار. كما يمكنك تنزيل نسخة احتياطية JSON من قاعدة البيانات في أي وقت (مستبعد منها تشفيرات كلمات المرور).
                  </p>
                  <a
                    href="/api/system/export-zip"
                    className="inline-flex items-center justify-center gap-2 w-full h-11 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg"
                  >
                    <Download className="w-4 h-4" />
                    <span>تنزيل ملف gendy-platform.zip</span>
                  </a>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await downloadAuthenticatedFile(
                          '/api/teacher/backup/export-json',
                          `gendy-backup-${new Date().toISOString().slice(0, 10)}.json`,
                          'تعذر تنزيل النسخة الاحتياطية'
                        );
                        notify('ok', 'تم تنزيل النسخة الاحتياطية بنجاح');
                      } catch (err) {
                        notify('err', err instanceof Error ? err.message : 'تعذر تنزيل النسخة الاحتياطية');
                      }
                    }}
                    className="inline-flex items-center justify-center gap-2 w-full h-10 text-xs font-medium text-[#0F1F2E] border border-[#DCE3EC] hover:bg-[#F1F4F8] rounded-lg"
                  >
                    <Database className="w-4 h-4" aria-hidden="true" />
                    <span>تنزيل نسخة احتياطية للبيانات (JSON)</span>
                  </button>
                </section>
              </div>

              <section className="bg-white border border-[#DCE3EC] rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-[#DCE3EC]">
                  <h2 className="text-sm font-semibold text-[#0F1F2E]">سجل التدقيق الأمني</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-[#F8F9FB] border-b border-[#DCE3EC] text-[#4D6073]">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">الحدث</th>
                        <th className="py-2.5 px-4 font-medium">المستخدم</th>
                        <th className="py-2.5 px-4 font-medium">التوقيت</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DCE3EC]">
                      {auditLogs.map((l) => (
                        <tr key={l.id}>
                          <td className="py-2.5 px-4 text-[#0F1F2E]">{l.summary_ar}</td>
                          <td className="py-2.5 px-4 text-[#4D6073]">{l.actor_name || 'نظام'}</td>
                          <td className="py-2.5 px-4 text-[#6C7F92] tabular-nums">
                            {new Date(l.created_at).toLocaleString('ar-EG')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </main>
      </div>

      {/* Create / Edit Exam Modal */}
      {examFormOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1F2E]/50 p-4 overflow-y-auto" role="dialog" aria-modal="true">
          <form
            onSubmit={handleSaveExam}
            className="w-full max-w-2xl bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-5 shadow-xl my-auto max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-[#0F1F2E]">
                {editingExamId ? 'تعديل إعدادات الامتحان' : 'إنشاء امتحان جديد'}
              </h2>
              <button type="button" onClick={() => setExamFormOpen(false)} aria-label="إغلاق">
                <X className="w-5 h-5 text-[#4D6073]" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#4D6073] mb-1">النوع</label>
                <select
                  value={examForm.exam_kind}
                  onChange={(e) => setExamForm((p) => ({ ...p, exam_kind: e.target.value as ExamKind }))}
                  className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                >
                  <option value="exam">امتحان</option>
                  <option value="homework">واجب منزلي</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4D6073] mb-1">العنوان</label>
                <input
                  type="text"
                  required
                  value={examForm.title}
                  onChange={(e) => setExamForm((p) => ({ ...p, title: e.target.value }))}
                  className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4D6073] mb-1">المادة الدراسية</label>
                <input
                  type="text"
                  required
                  value={examForm.subject}
                  onChange={(e) => setExamForm((p) => ({ ...p, subject: e.target.value }))}
                  placeholder="مثال: الرياضيات / الفيزياء / الفقه"
                  className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#4D6073] mb-1">وصف وتعليمات الامتحان</label>
              <textarea
                rows={2}
                value={examForm.description}
                onChange={(e) => setExamForm((p) => ({ ...p, description: e.target.value }))}
                className="w-full p-3 rounded-lg border border-[#DCE3EC] text-sm"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#4D6073] mb-1">المدة (دقيقة)</label>
                <input
                  type="number"
                  min={1}
                  max={480}
                  value={examForm.duration_minutes}
                  onChange={(e) => setExamForm((p) => ({ ...p, duration_minutes: Number(e.target.value) }))}
                  className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4D6073] mb-1">نسبة النجاح %</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={examForm.pass_percent}
                  onChange={(e) => setExamForm((p) => ({ ...p, pass_percent: Number(e.target.value) }))}
                  className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4D6073] mb-1">عدد المحاولات</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={examForm.max_attempts}
                  onChange={(e) => setExamForm((p) => ({ ...p, max_attempts: Number(e.target.value) }))}
                  className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#4D6073] mb-1">عرض النتيجة</label>
                <select
                  value={examForm.show_results_mode}
                  onChange={(e) => setExamForm((p) => ({ ...p, show_results_mode: e.target.value as ShowResultsMode }))}
                  className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                >
                  <option value="immediate">فور التسليم</option>
                  <option value="after_close">بعد انتهاء موعد الإغلاق</option>
                  <option value="teacher_review">بعد مراجعة المعلم</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4D6073] mb-1">يفتح في (اختياري)</label>
                <input
                  type="datetime-local"
                  value={examForm.opens_at}
                  onChange={(e) => setExamForm((p) => ({ ...p, opens_at: e.target.value }))}
                  className="w-full h-10 px-2 rounded-lg border border-[#DCE3EC] text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4D6073] mb-1">يغلق في (اختياري)</label>
                <input
                  type="datetime-local"
                  value={examForm.closes_at}
                  onChange={(e) => setExamForm((p) => ({ ...p, closes_at: e.target.value }))}
                  className="w-full h-10 px-2 rounded-lg border border-[#DCE3EC] text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-5 text-xs text-[#0F1F2E]">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={examForm.shuffle_questions}
                  onChange={(e) => setExamForm((p) => ({ ...p, shuffle_questions: e.target.checked }))}
                  className="accent-[#0C5E6B]"
                />
                <span>خلط ترتيب الأسئلة</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={examForm.shuffle_options}
                  onChange={(e) => setExamForm((p) => ({ ...p, shuffle_options: e.target.checked }))}
                  className="accent-[#0C5E6B]"
                />
                <span>خلط ترتيب الاختيارات</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={examForm.allow_review}
                  onChange={(e) => setExamForm((p) => ({ ...p, allow_review: e.target.checked }))}
                  className="accent-[#0C5E6B]"
                />
                <span>السماح للطالب بمراجعة إجاباته</span>
              </label>
            </div>

            <MultiGradePicker
              grades={grades}
              selectedIds={examForm.grade_ids}
              onChange={(ids) => setExamForm((p) => ({ ...p, grade_ids: ids }))}
            />

            <div className="flex justify-end gap-2 pt-3 border-t border-[#DCE3EC]">
              <button
                type="button"
                onClick={() => setExamFormOpen(false)}
                className="px-4 py-2 text-sm text-[#4D6073] hover:bg-[#F1F4F8] rounded-lg"
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg"
              >
                {editingExamId ? 'حفظ التعديلات' : 'إنشاء الامتحان'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Student Attempt History Modal */}
      {historyModal.open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1F2E]/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-3xl bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-4 shadow-xl my-auto max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-display text-lg font-bold text-[#0F1F2E]">
                سجل محاولات الطالب: {historyModal.studentName}
              </h2>
              <button
                type="button"
                onClick={() => setHistoryModal((prev) => ({ ...prev, open: false }))}
                aria-label="إغلاق"
              >
                <X className="w-5 h-5 text-[#4D6073]" />
              </button>
            </div>
            {historyModal.loading ? (
              <div className="py-10 text-center text-sm text-[#4D6073]">جارٍ تحميل سجل المحاولات...</div>
            ) : historyModal.attempts.length === 0 ? (
              <div className="py-10 text-center text-sm text-[#4D6073]">لا توجد محاولات مسجّلة لهذا الطالب بعد.</div>
            ) : (
              <div className="overflow-x-auto border border-[#DCE3EC] rounded-lg">
                <table className="w-full text-xs text-right">
                  <thead className="bg-[#F8F9FB] border-b border-[#DCE3EC] text-[#4D6073]">
                    <tr>
                      <th className="py-2.5 px-3 font-medium">الامتحان</th>
                      <th className="py-2.5 px-3 font-medium">محاولة</th>
                      <th className="py-2.5 px-3 font-medium">الدخول</th>
                      <th className="py-2.5 px-3 font-medium">التسليم</th>
                      <th className="py-2.5 px-3 font-medium">الدرجة</th>
                      <th className="py-2.5 px-3 font-medium">الحالة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE3EC]">
                    {historyModal.attempts.map((a) => (
                      <tr key={a.id} className="hover:bg-[#F8F9FB]">
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-[#0F1F2E]">{a.exam_title}</div>
                          <div className="text-[#6C7F92]">{a.exam_subject}</div>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums">{a.attempt_number}</td>
                        <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-[#4D6073]">
                          {new Date(a.started_at).toLocaleString('ar-EG')}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-[#4D6073]">
                          {a.submitted_at ? new Date(a.submitted_at).toLocaleString('ar-EG') : '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                          {a.score_earned} / {a.score_total}
                        </td>
                        <td className="py-2.5 px-3">
                          {a.status === 'in_progress' && <span className="text-[#92560A]">قيد الحل</span>}
                          {a.status === 'expired' && <span className="text-[#A6292E]">منتهية الوقت</span>}
                          {a.needs_manual_grading === 1 && a.status !== 'in_progress' && (
                            <span className="text-[#92560A] font-medium">بانتظار التصحيح</span>
                          )}
                          {(a.status === 'graded' || a.status === 'submitted') && a.needs_manual_grading === 0 && (
                            <span className={a.passed === 1 ? 'text-[#116B45]' : 'text-[#A6292E]'}>
                              {a.passed === 1 ? 'ناجح' : 'راسب'} ({a.percentage}%)
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Biometric Gate Modal for passwords & device rotation */}
      <BiometricGateModal
        open={bioModal.open}
        onClose={() => setBioModal((prev) => ({ ...prev, open: false }))}
        title={bioModal.title}
        description={bioModal.description}
        actionScope={bioModal.scope}
        onVerified={handleBioVerified}
      >
        {bioModal.kind !== 'unbind' && (
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-[#4D6073] mb-1">كلمة المرور الجديدة (8 أحرف على الأقل)</label>
              <input
                type="password"
                minLength={8}
                required
                value={modalNewPassword}
                onChange={(e) => setModalNewPassword(e.target.value)}
                dir="ltr"
                className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
              />
            </div>
            {bioModal.kind === 'approve_req' && (
              <div>
                <label className="block text-xs font-medium text-[#4D6073] mb-1">ملاحظة للطالب (اختياري)</label>
                <input
                  type="text"
                  value={modalNote}
                  onChange={(e) => setModalNote(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm"
                />
              </div>
            )}
          </div>
        )}
      </BiometricGateModal>
    </div>
  );
}
