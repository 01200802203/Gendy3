import { useEffect, useState } from 'react';
import { ShieldCheck, Fingerprint, AlertTriangle, X } from 'lucide-react';
import { checkWebAuthnSupport, verifyTeacherBiometric } from '../lib/webauthnClient.ts';

interface BiometricGateModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  actionScope: 'change_teacher_password' | 'reset_student_password' | 'recover_teacher_password' | 'unbind_device';
  identifier?: string;
  onVerified: (verificationToken: string) => Promise<void> | void;
  confirmLabel?: string;
  children?: React.ReactNode;
}

export function BiometricGateModal({
  open,
  onClose,
  title,
  description,
  actionScope,
  identifier,
  onVerified,
  confirmLabel = 'التحقق بالبصمة وتنفيذ الإجراء',
  children,
}: BiometricGateModalProps) {
  const [supportNote, setSupportNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    checkWebAuthnSupport().then((info) => {
      if (!info.supported || !info.platformAvailable) {
        setSupportNote(info.reason || 'التحقق البيومتري غير متاح على هذا المتصفح.');
      } else {
        setSupportNote(null);
      }
    });
  }, [open]);

  if (!open) return null;

  const handleProceed = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await verifyTeacherBiometric(actionScope, identifier);
      await onVerified(res.verification_token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل التحقق البيومتري');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1F2E]/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="biometric-modal-title"
    >
      <div className="w-full max-w-md bg-white border border-[#DCE3EC] rounded-xl p-6 space-y-5 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#EAF3F5] text-[#0C5E6B] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h3 id="biometric-modal-title" className="text-base font-semibold text-[#0F1F2E]">
                {title}
              </h3>
              <p className="text-xs text-[#4D6073] mt-0.5">بوابة تحقق WebAuthn — الجهاز الأساسي المرتبط</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-md text-[#4D6073] hover:text-[#0F1F2E] hover:bg-[#F1F4F8]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-sm leading-relaxed text-[#4D6073]">{description}</p>

        {children}

        {supportNote && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-[#FAF2E5] border border-[#E7D0A7] text-xs leading-relaxed text-[#92560A]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{supportNote}</span>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-lg bg-[#FBECEE] border border-[#E5B8BE] text-xs leading-relaxed text-[#A6292E]">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#DCE3EC]">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-4 py-2 text-sm font-medium text-[#4D6073] hover:text-[#0F1F2E] rounded-lg hover:bg-[#F1F4F8] whitespace-nowrap"
          >
            إلغاء
          </button>
          <button
            type="button"
            onClick={handleProceed}
            disabled={busy}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0C5E6B] hover:bg-[#084852] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
          >
            <Fingerprint className="w-4 h-4" aria-hidden="true" />
            <span>{busy ? 'جارٍ التحقق من البصمة...' : confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
