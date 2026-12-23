import { useCallback, useEffect, useState } from 'react';
import type { AttemptDetail, BootstrapStatus, UserProfile } from '../shared/types.ts';
import { apiFetch, setAuthToken } from './lib/api.ts';
import { LandingAndAuth } from './components/LandingAndAuth.tsx';
import { TeacherDashboard } from './components/TeacherDashboard.tsx';
import { StudentDashboard } from './components/StudentDashboard.tsx';
import { ExamTaker } from './components/ExamTaker.tsx';
import { AttemptResultView } from './components/AttemptResultView.tsx';

export default function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapStatus | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeAttempt, setActiveAttempt] = useState<AttemptDetail | null>(null);
  const [viewingResult, setViewingResult] = useState<AttemptDetail | null>(null);

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await apiFetch<BootstrapStatus>('/api/bootstrap-status');
      setBootstrap(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر الاتصال بالخادم');
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/me');
      setUser(res.user);
    } catch {
      setAuthToken(null);
      setUser(null);
    }
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    if (!user) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        apiFetch('/api/auth/ping', { method: 'POST' }).catch(() => {
          // Non-fatal background heartbeat
        });
      }
    }, 5 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [user]);

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setActiveAttempt(null);
    setViewingResult(null);
    loadBootstrap();
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F8F9FB] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <div className="font-display text-2xl font-bold text-[#0F1F2E]">الجندي</div>
          <p className="text-sm text-[#4D6073]">جارٍ تحميل المنصة...</p>
        </div>
      </div>
    );
  }

  if (error || !bootstrap) {
    return (
      <div className="min-h-screen bg-[#F8F9FB] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-[#DCE3EC] rounded-xl p-6 text-center space-y-4">
          <h1 className="font-display text-xl font-bold text-[#0F1F2E]">تعذر تحميل منصة الجندي</h1>
          <p className="text-sm text-[#4D6073]">{error || 'يرجى التحقق من تشغيل الخادم وقاعدة البيانات.'}</p>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              loadBootstrap();
            }}
            className="px-5 py-2 text-sm font-medium text-white bg-[#0C5E6B] rounded-lg"
          >
            إعادة المحاولة
          </button>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LandingAndAuth
        bootstrap={bootstrap}
        onAuthenticated={(u) => setUser(u)}
        onBootstrapRefresh={loadBootstrap}
      />
    );
  }

  if (user.role === 'student' && activeAttempt) {
    return (
      <ExamTaker
        attempt={activeAttempt}
        onSubmitted={(updated) => {
          setActiveAttempt(null);
          setViewingResult(updated);
        }}
        onExit={() => setActiveAttempt(null)}
      />
    );
  }

  if (user.role === 'student' && viewingResult) {
    return (
      <AttemptResultView
        attempt={viewingResult}
        onBack={() => setViewingResult(null)}
      />
    );
  }

  if (user.role === 'teacher') {
    return (
      <TeacherDashboard
        user={user}
        grades={bootstrap.grades}
        onRefreshUser={refreshUser}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <StudentDashboard
      user={user}
      onStartAttempt={(a) => {
        setViewingResult(null);
        setActiveAttempt(a);
      }}
      onOpenResult={(a) => {
        setActiveAttempt(null);
        setViewingResult(a);
      }}
      onLogout={handleLogout}
    />
  );
}
