import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookOpenCheck,
  Download,
  Fingerprint,
  Lock,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { BootstrapStatus, UserProfile } from '../../shared/types.ts';
import { apiFetch, setAuthToken } from '../lib/api.ts';
import { verifyTeacherBiometric } from '../lib/webauthnClient.ts';
import { SafeImage } from './SafeImage.tsx';
import { SingleGradePicker } from './GradePicker.tsx';

type AuthMode = 'login' | 'student_register' | 'teacher_setup' | 'student_reset_request' | 'teacher_recover';

interface LandingAndAuthProps {
  bootstrap: BootstrapStatus;
  onAuthenticated: (user: UserProfile) => void;
  onBootstrapRefresh: () => void;
}

const HERO_IMG = '/src/assets/images/gendy_hero_study_1798035542918.jpg';
const EXAM_IMG = '/src/assets/images/gendy_exam_hall_1798035543884.jpg';
const SEC_IMG = '/src/assets/images/gendy_security_key_1798035544064.jpg';

export function LandingAndAuth({ bootstrap, onAuthenticated, onBootstrapRefresh }: LandingAndAuthProps) {
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>(bootstrap.teacher_exists ? 'login' : 'teacher_setup');
  const [gradeTrack, setGradeTrack] = useState<'general' | 'azhar' | 'baccalaureate'>('general');

  // Form state
  const [fullName, setFullName] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [gradeId, setGradeId] = useState('');
  const [reason, setReason] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const openModal = (mode: AuthMode) => {
    setError(null);
    setNotice(null);
    setAuthMode(mode);
    setAuthOpen(true);
  };

  const gradesByStage = useMemo(() => {
    const filtered = bootstrap.grades.filter((g) => g.track === gradeTrack);
    const map = new Map<string, typeof filtered>();
    for (const g of filtered) {
      const list = map.get(g.stage_ar) ?? [];
      list.push(g);
      map.set(g.stage_ar, list);
    }
    return Array.from(map.entries());
  }, [bootstrap.grades, gradeTrack]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (authMode === 'teacher_setup') {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/teacher/setup', {
          method: 'POST',
          body: JSON.stringify({
            full_name: fullName,
            identifier,
            email: email || identifier,
            phone,
            password,
            setup_code: setupCode,
          }),
        });
        setAuthToken(res.token);
        onBootstrapRefresh();
        onAuthenticated(res.user);
      } else if (authMode === 'login') {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ identifier, password }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else if (authMode === 'student_register') {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/student/register', {
          method: 'POST',
          body: JSON.stringify({
            full_name: fullName,
            identifier,
            email,
            phone,
            grade_id: gradeId,
            password,
          }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else if (authMode === 'student_reset_request') {
        const res = await apiFetch<{ message: string }>('/api/password-requests', {
          method: 'POST',
          body: JSON.stringify({ identifier, reason }),
        });
        setNotice(res.message);
        setReason('');
      } else if (authMode === 'teacher_recover') {
        if (newPassword.length < 8) {
          throw new Error('كلمة المرور الجديدة يجب أن تتكون من 8 أحرف على الأقل');
        }
        const verified = await verifyTeacherBiometric('recover_teacher_password', identifier);
        const res = await apiFetch<{ message: string }>('/api/auth/teacher/recover', {
          method: 'POST',
          body: JSON.stringify({
            verification_token: verified.verification_token,
            new_password: newPassword,
          }),
        });
        setNotice(res.message);
        setNewPassword('');
        setAuthMode('login');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء تنفيذ العملية');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F9FB] text-[#0F1F2E]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-[#DCE3EC]">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a href="#top" className="font-display text-xl font-bold tracking-tight text-[#0F1F2E] whitespace-nowrap shrink-0">
            الجندي
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#4D6073]">
            <a href="#workflow" className="hover:text-[#0F1F2E] transition-colors whitespace-nowrap shrink-0">
              آلية العمل
            </a>
            <a href="#grades" className="hover:text-[#0F1F2E] transition-colors whitespace-nowrap shrink-0">
              الصفوف المصرية
            </a>
            <a href="#security" className="hover:text-[#0F1F2E] transition-colors whitespace-nowrap shrink-0">
              الأمان والبصمة
            </a>
            <a
              href="/api/system/export-zip"
              className="hover:text-[#0C5E6B] transition-colors whitespace-nowrap shrink-0"
            >
              تحميل الحزمة
            </a>
          </nav>

          <button
            type="button"
            onClick={() => openModal(bootstrap.teacher_exists ? 'login' : 'teacher_setup')}
            className="px-4 py-2 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {bootstrap.teacher_exists ? 'دخول المنصة' : 'إعداد حساب المعلم'}
          </button>
        </div>
      </header>

      <main id="top">
        {/* Hero Split */}
        <section className="max-w-7xl mx-auto px-6 py-12 lg:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
              <p className="text-xs font-medium text-[#0C5E6B]">
                التعليم العام والأزهري · امتحانات مؤقتة وتصحيح فوري · حماية WebAuthn
              </p>
              <h1 className="font-display text-3xl sm:text-4xl lg:text-[2.75rem] font-bold leading-[1.2] text-[#0F1F2E] [text-wrap:balance]">
                منصة الجندي لإدارة الامتحانات ومتابعة الطلاب من رابط واحد
              </h1>
              <p className="text-base leading-relaxed text-[#4D6073] max-w-xl">
                بيئة تعليمية متكاملة للمعلمين والطلاب في مصر، تدعم جميع صفوف التعليم العام والأزهري والبكالوريا المصرية، وتجمع بين إنشاء الأسئلة، الحفظ التلقائي للإجابات، التصحيح الآلي واليدوي، وحماية كلمات المرور عبر بصمة وجه المعلم المرتبطة بجهازه الأول.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => openModal(bootstrap.teacher_exists ? 'student_register' : 'teacher_setup')}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] rounded-lg transition-colors whitespace-nowrap"
                >
                  <span>{bootstrap.teacher_exists ? 'إنشاء حساب طالب' : 'بدء إعداد المنصة'}</span>
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => openModal('login')}
                  className="px-5 py-2.5 text-sm font-medium text-[#0F1F2E] bg-white border border-[#DCE3EC] hover:border-[#C4CFDD] rounded-lg transition-colors whitespace-nowrap"
                >
                  تسجيل الدخول
                </button>
                <a
                  href="/api/system/export-zip"
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-[#4D6073] hover:text-[#0C5E6B] transition-colors whitespace-nowrap"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  <span>تنزيل ملف ZIP الجاهز</span>
                </a>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="h-72 sm:h-96 lg:h-full min-h-[340px] rounded-xl overflow-hidden border border-[#DCE3EC] bg-[#EAF3F5]">
                <SafeImage
                  src={HERO_IMG}
                  alt="مكتب دراسي هادئ يمثل منصة الجندي التعليمية"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
          </div>

          {/* Full-width 4-column structured facts strip below hero split */}
          <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 border-t border-b border-[#DCE3EC] bg-white">
            {[
              { label: 'الصفوف المدعومة', value: `${bootstrap.grades.length || 32} صفًا`, note: 'العام والأزهري والبكالوريا' },
              { label: 'أنواع الأسئلة', value: '4 أنماط', note: 'اختيار · صواب وخطأ · قصيرة · مقالي' },
              { label: 'التحقق الأمني', value: 'WebAuthn', note: 'مربوط بجهاز المعلم الأساسي' },
              { label: 'بيئة الاستضافة', value: 'Cloudflare', note: 'Pages · Workers · D1 · R2' },
            ].map((stat, idx) => (
              <div
                key={stat.label}
                className={`p-5 ${idx > 0 ? 'lg:border-r lg:border-[#DCE3EC]' : ''} ${idx % 2 === 1 ? 'border-r border-[#DCE3EC] lg:border-r' : ''} ${idx >= 2 ? 'border-t border-[#DCE3EC] lg:border-t-0' : ''}`}
              >
                <div className="text-xs text-[#4D6073]">{stat.label}</div>
                <div className="mt-1 font-display text-xl font-bold text-[#0F1F2E] tabular-nums">{stat.value}</div>
                <div className="mt-0.5 text-xs text-[#6C7F92]">{stat.note}</div>
              </div>
            ))}
          </div>
        </section>

        {/* Workflow Section */}
        <section id="workflow" className="max-w-7xl mx-auto px-6 py-16 border-t border-[#DCE3EC]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-5">
              <div className="h-72 lg:h-full min-h-[280px] rounded-xl overflow-hidden border border-[#DCE3EC] bg-white">
                <SafeImage
                  src={EXAM_IMG}
                  alt="بيئة أداء الامتحانات الرقمية والتصحيح في منصة الجندي"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
            <div className="lg:col-span-7 flex flex-col justify-center space-y-8">
              <div>
                <p className="text-xs font-medium text-[#0C5E6B]">تشغيل حقيقي متكامل</p>
                <h2 className="mt-2 font-display text-2xl sm:text-3xl font-bold text-[#0F1F2E] [text-wrap:balance]">
                  دورة امتحان كاملة من الإعداد وحتى تصدير الدرجات
                </h2>
              </div>

              <div className="space-y-6 divide-y divide-[#DCE3EC]">
                {[
                  {
                    num: '01',
                    title: 'إنشاء الامتحانات وإرفاق الصور',
                    desc: 'حدد الصفوف المستهدفة، المدة الزمنية، عدد المحاولات، ترتيب الأسئلة العشوائي، وارفع صور المسائل والرسومات البيانية مباشرة إلى تخزين R2.',
                  },
                  {
                    num: '02',
                    title: 'أداء مؤقت مع حفظ تلقائي للإجابات',
                    desc: 'يُحسب وقت الامتحان على الخادم وليس في المتصفح فقط، مع حفظ كل إجابة فور اختيارها وتسليم تلقائي عند انتهاء الوقت.',
                  },
                  {
                    num: '03',
                    title: 'تصحيح آلي ويدوي وإدارة المحاولات',
                    desc: 'تُصحح أسئلة الاختيار من متعدد والصواب والخطأ والإجابة القصيرة تلقائيًا، مع لوحة كاملة لتصحيح الأسئلة المقالية، إعادة فتح المحاولات، وتصدير ملفات CSV عربية.',
                  },
                ].map((step) => (
                  <div key={step.num} className="pt-5 first:pt-0 flex items-start gap-4">
                    <span className="font-mono text-sm font-semibold text-[#0C5E6B] tabular-nums pt-0.5">{step.num}.</span>
                    <div>
                      <h3 className="text-base font-semibold text-[#0F1F2E]">{step.title}</h3>
                      <p className="mt-1 text-sm leading-relaxed text-[#4D6073]">{step.desc}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Egyptian & Azhar Grades Coverage */}
        <section id="grades" className="max-w-7xl mx-auto px-6 py-16 border-t border-[#DCE3EC]">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
            <div>
              <p className="text-xs font-medium text-[#0C5E6B]">تصنيف دراسي معتمد</p>
              <h2 className="mt-2 font-display text-2xl sm:text-3xl font-bold text-[#0F1F2E]">
                جميع الصفوف المصرية العامة والأزهرية والبكالوريا
              </h2>
            </div>

            <div className="inline-flex items-center gap-1 p-1 bg-[#EAEFF5] rounded-lg self-start">
              <button
                type="button"
                onClick={() => setGradeTrack('general')}
                className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  gradeTrack === 'general' ? 'bg-white text-[#0F1F2E] shadow-sm' : 'text-[#4D6073] hover:text-[#0F1F2E]'
                }`}
              >
                التعليم العام
              </button>
              <button
                type="button"
                onClick={() => setGradeTrack('azhar')}
                className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  gradeTrack === 'azhar' ? 'bg-white text-[#8F6320] shadow-sm' : 'text-[#4D6073] hover:text-[#0F1F2E]'
                }`}
              >
                التعليم الأزهري
              </button>
              <button
                type="button"
                onClick={() => setGradeTrack('baccalaureate')}
                className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  gradeTrack === 'baccalaureate' ? 'bg-white text-[#0C5E6B] shadow-sm' : 'text-[#4D6073] hover:text-[#0F1F2E]'
                }`}
              >
                البكالوريا
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {gradesByStage.map(([stageLabel, items]) => (
              <div key={stageLabel} className="bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-4">
                <div className="pb-3 border-b border-[#DCE3EC]">
                  <h3 className="text-base font-semibold text-[#0F1F2E]">{stageLabel}</h3>
                  <p className="text-xs text-[#6C7F92] mt-0.5 tabular-nums">{items.length} صفوف / شعب دراسية</p>
                </div>
                <ul className="space-y-2.5 text-sm text-[#4D6073]">
                  {items.map((g) => (
                    <li key={g.id} className="flex items-center justify-between gap-2">
                      <span>{g.name_ar}</span>
                      {g.branch_ar && <span className="text-xs text-[#6C7F92]">{g.branch_ar}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        {/* Security Section */}
        <section id="security" className="max-w-7xl mx-auto px-6 py-16 border-t border-[#DCE3EC]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-7 flex flex-col justify-center space-y-6">
              <p className="text-xs font-medium text-[#0C5E6B]">حماية الحسابات والبيانات</p>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#0F1F2E] [text-wrap:balance]">
                بصمة وجه المعلم مربوطة بالجهاز الأول ولا تتجاوزها كلمات المرور
              </h2>
              <p className="text-sm leading-relaxed text-[#4D6073] max-w-2xl">
                لا توجد أي كلمات مرور أو مفاتيح سرية داخل الكود. تُخزّن كلمات المرور بتجزئة PBKDF2-SHA256 مع ملح عشوائي لكل مستخدم، وتبقى عمليات تغيير أو استعادة كلمات المرور مغلقة بالكامل حتى يُصدّق عليها المعلم عبر مفتاح WebAuthn المسجّل على جهازه الأول.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                <div className="p-4 bg-white border border-[#DCE3EC] rounded-lg space-y-1.5">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#0F1F2E]">
                    <Fingerprint className="w-4 h-4 text-[#0C5E6B]" aria-hidden="true" />
                    <span>تقييد الجهاز الأساسي</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#4D6073]">
                    يرتبط حساب المعلم بأول جهاز يتم تفعيل بصمته، ويُمنع تسجيل جهاز ثانٍ أو فك الربط إلا بعد التحقق التشفيري من الجهاز الأول نفسه.
                  </p>
                </div>
                <div className="p-4 bg-white border border-[#DCE3EC] rounded-lg space-y-1.5">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#0F1F2E]">
                    <Lock className="w-4 h-4 text-[#0C5E6B]" aria-hidden="true" />
                    <span>حماية بيانات الطلاب</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#4D6073]">
                    لا تُرسل الإجابات النموذجية إلى متصفح الطالب أثناء الامتحان، ولا يستطيع الطالب تغيير كلمة مروره إلا بطلب يوافق عليه المعلم بيومتريًا.
                  </p>
                </div>
              </div>
            </div>
            <div className="lg:col-span-5">
              <div className="h-72 lg:h-full min-h-[280px] rounded-xl overflow-hidden border border-[#DCE3EC] bg-[#0F1F2E]">
                <SafeImage
                  src={SEC_IMG}
                  alt="رمز الحماية والتحقق البيومتري في منصة الجندي"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#DCE3EC] bg-white">
        <div className="max-w-7xl mx-auto px-6 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#4D6073]">
          <div className="flex items-center gap-2">
            <BookOpenCheck className="w-4 h-4 text-[#0C5E6B]" aria-hidden="true" />
            <span>منصة الجندي التعليمية · Gendy</span>
          </div>
          <div className="flex items-center gap-6">
            <a href="/api/system/export-zip" className="hover:text-[#0C5E6B] transition-colors">
              تنزيل المشروع (ZIP)
            </a>
            <button
              type="button"
              onClick={() => openModal(bootstrap.teacher_exists ? 'login' : 'teacher_setup')}
              className="hover:text-[#0C5E6B] transition-colors"
            >
              {bootstrap.teacher_exists ? 'تسجيل الدخول' : 'إعداد حساب المعلم'}
            </button>
          </div>
        </div>
      </footer>

      {/* Auth Modal */}
      {authOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1F2E]/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg bg-white border border-[#DCE3EC] rounded-xl p-6 sm:p-7 space-y-5 shadow-xl my-auto">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-xl font-bold text-[#0F1F2E]">
                  {authMode === 'teacher_setup' && 'إعداد حساب المعلم الأول'}
                  {authMode === 'login' && 'تسجيل الدخول إلى منصة الجندي'}
                  {authMode === 'student_register' && 'إنشاء حساب طالب جديد'}
                  {authMode === 'student_reset_request' && 'طلب إعادة تعيين كلمة مرور الطالب'}
                  {authMode === 'teacher_recover' && 'استعادة كلمة مرور المعلم بالبصمة'}
                </h2>
                <p className="text-xs text-[#4D6073] mt-1">
                  {authMode === 'teacher_setup' && 'يظهر هذا الإعداد مرة واحدة فقط لإنشاء حساب المعلم المالك للمنصة.'}
                  {authMode === 'login' && 'ادخل بحساب المعلم أو الطالب للوصول إلى لوحة التحكم.'}
                  {authMode === 'student_register' && 'اختر مسارك (عام أو أزهري) وصفك الدراسي لعرض امتحاناتك.'}
                  {authMode === 'student_reset_request' && 'يصل طلبك إلى المعلم ولا يُنفّذ إلا بعد التحقق من بصمته.'}
                  {authMode === 'teacher_recover' && 'يتطلب استخدام نفس الجهاز الأول المسجّل ببصمة وجه المعلم.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAuthOpen(false)}
                aria-label="إغلاق"
                className="p-1.5 rounded-md text-[#4D6073] hover:text-[#0F1F2E] hover:bg-[#F1F4F8]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {bootstrap.teacher_exists && (
              <div className="flex items-center gap-1 p-1 bg-[#F1F4F8] rounded-lg">
                {([
                  ['login', 'دخول'],
                  ['student_register', 'تسجيل طالب'],
                  ['student_reset_request', 'نسيت كلمة المرور'],
                ] as const).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setError(null);
                      setNotice(null);
                      setAuthMode(mode);
                    }}
                    className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      authMode === mode || (mode === 'student_reset_request' && authMode === 'teacher_recover')
                        ? 'bg-white text-[#0F1F2E] shadow-sm'
                        : 'text-[#4D6073] hover:text-[#0F1F2E]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {error && (
              <div className="p-3 rounded-lg bg-[#FBECEE] border border-[#E5B8BE] text-xs leading-relaxed text-[#A6292E]">
                {error}
              </div>
            )}
            {notice && (
              <div className="p-3 rounded-lg bg-[#EAF5F0] border border-[#B7DEC9] text-xs leading-relaxed text-[#116B45]">
                {notice}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {(authMode === 'teacher_setup' || authMode === 'student_register') && (
                <div>
                  <label className="block text-sm font-medium text-[#0F1F2E] mb-1.5">الاسم الكامل</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="مثال: أحمد محمد الجندي"
                    className="w-full h-11 px-3 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-[#0F1F2E] mb-1.5">
                  {authMode === 'teacher_setup' || authMode === 'teacher_recover'
                    ? 'البريد الإلكتروني أو اسم مستخدم المعلم'
                    : 'رقم الهاتف أو اسم المستخدم'}
                </label>
                <input
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder={authMode === 'student_register' ? '01xxxxxxxxx أو اسم مستخدم' : 'teacher@example.com'}
                  className="w-full h-11 px-3 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                  dir="ltr"
                />
              </div>

              {authMode === 'student_register' && (
                <>
                  <SingleGradePicker grades={bootstrap.grades} value={gradeId} onChange={setGradeId} />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-[#4D6073] mb-1">رقم الهاتف (اختياري)</label>
                      <input
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                        dir="ltr"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#4D6073] mb-1">البريد الإلكتروني (اختياري)</label>
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                        dir="ltr"
                      />
                    </div>
                  </div>
                </>
              )}

              {(authMode === 'login' || authMode === 'teacher_setup' || authMode === 'student_register') && (
                <div>
                  <label className="block text-sm font-medium text-[#0F1F2E] mb-1.5">كلمة المرور</label>
                  <input
                    type="password"
                    required
                    minLength={authMode === 'login' ? 1 : 8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={authMode === 'login' ? '••••••••' : '8 أحرف على الأقل'}
                    className="w-full h-11 px-3 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                    dir="ltr"
                  />
                </div>
              )}

              {authMode === 'teacher_setup' && bootstrap.setup_code_required && (
                <div>
                  <label className="block text-sm font-medium text-[#0F1F2E] mb-1.5">كود إعداد المعلم</label>
                  <input
                    type="password"
                    required
                    value={setupCode}
                    onChange={(e) => setSetupCode(e.target.value)}
                    placeholder="أدخل كود إعداد المعلم الأولي"
                    className="w-full h-11 px-3 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                    dir="ltr"
                  />
                </div>
              )}

              {authMode === 'student_reset_request' && (
                <div>
                  <label className="block text-sm font-medium text-[#0F1F2E] mb-1.5">ملاحظة للمعلم (اختياري)</label>
                  <textarea
                    rows={3}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="مثال: نسيت كلمة المرور وأحتاج إلى تعيين كلمة جديدة"
                    className="w-full px-3 py-2 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                  />
                </div>
              )}

              {authMode === 'teacher_recover' && (
                <div>
                  <label className="block text-sm font-medium text-[#0F1F2E] mb-1.5">كلمة المرور الجديدة للمعلم</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="8 أحرف على الأقل"
                    className="w-full h-11 px-3 rounded-lg border border-[#DCE3EC] text-sm focus:border-[#0C5E6B] focus:outline-none"
                    dir="ltr"
                  />
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-[#4D6073]">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#0C5E6B]" aria-hidden="true" />
                    <span>سيُطلب منك التحقق عبر بصمة الوجه من الجهاز الأساسي المرتبط.</span>
                  </p>
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] disabled:opacity-60 rounded-lg transition-colors"
              >
                {busy
                  ? 'جارٍ التنفيذ...'
                  : authMode === 'teacher_setup'
                    ? 'إنشاء حساب المعلم وبدء المنصة'
                    : authMode === 'login'
                      ? 'تسجيل الدخول'
                      : authMode === 'student_register'
                        ? 'إنشاء حساب الطالب'
                        : authMode === 'student_reset_request'
                          ? 'إرسال الطلب إلى المعلم'
                          : 'التحقق بالبصمة واستعادة كلمة المرور'}
              </button>
            </form>

            {bootstrap.teacher_exists && (authMode === 'student_reset_request' || authMode === 'teacher_recover') && (
              <div className="pt-3 border-t border-[#DCE3EC] text-center">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setNotice(null);
                    setAuthMode(authMode === 'teacher_recover' ? 'student_reset_request' : 'teacher_recover');
                  }}
                  className="text-xs font-medium text-[#0C5E6B] hover:underline"
                >
                  {authMode === 'teacher_recover'
                    ? 'العودة إلى طلب إعادة تعيين كلمة مرور الطالب'
                    : 'هل أنت المعلم؟ استعد كلمة المرور عبر بصمة الجهاز المرتبط'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
