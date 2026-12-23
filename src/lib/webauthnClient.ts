import { apiFetch } from './api.ts';

const DEVICE_ID_STORAGE_KEY = 'gendy_device_id';

/**
 * Generates a persistent random device identifier (NOT a credential or session token)
 * used alongside WebAuthn public-key binding so the teacher account stays locked to
 * the first enrolled device.
 */
export function getOrCreateDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && existing.length >= 16) return existing;
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const created = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
}

function base64UrlToUint8Array(b64url: string): Uint8Array {
  const base64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (base64.length % 4)) % 4;
  const bin = atob(base64 + '='.repeat(pad));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function checkWebAuthnSupport(): Promise<{
  supported: boolean;
  platformAvailable: boolean;
  inIframe: boolean;
  reason?: string;
}> {
  if (typeof window === 'undefined' || !('PublicKeyCredential' in window)) {
    return {
      supported: false,
      platformAvailable: false,
      inIframe: false,
      reason: 'هذا المتصفح لا يدعم معيار التحقق البيومتري WebAuthn.',
    };
  }
  const inIframe = window.self !== window.top;
  let platformAvailable = false;
  try {
    platformAvailable = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    platformAvailable = false;
  }
  if (!platformAvailable) {
    return {
      supported: true,
      platformAvailable: false,
      inIframe,
      reason: inIframe
        ? 'المعاينة تعمل داخل إطار مضمّن (iframe)، وبعض المتصفحات تمنع بصمة الوجه داخل الإطارات. افتح الرابط المباشر للمنصة بعد النشر على Cloudflare لتفعيل التحقق الحيوي الكامل.'
        : 'هذا الجهاز لا يوفّر حساس بصمة وجه أو إصبع مدمجًا ومفعّلًا في المتصفح (مثل Face ID أو Windows Hello أو بصمة أندرويد).',
    };
  }
  return { supported: true, platformAvailable: true, inIframe };
}

function mapWebAuthnError(err: unknown): Error {
  if (err instanceof Error) {
    if (err.name === 'NotAllowedError') {
      return new Error('تم إلغاء عملية التحقق البيومتري أو انتهى وقتها أو أن المتصفح منعها في الإطار الحالي.');
    }
    if (err.name === 'SecurityError') {
      return new Error('يتطلب التحقق البيومتري اتصال HTTPS آمنًا ونطاقًا مطابقًا لـ RP ID.');
    }
    if (err.name === 'NotSupportedError') {
      return new Error('هذا الجهاز لا يدعم نوع المفتاح البيومتري المطلوب.');
    }
    if (err.name === 'InvalidStateError') {
      return new Error('هذا المفتاح مسجّل بالفعل على هذا الجهاز.');
    }
    return err;
  }
  return new Error('تعذر إتمام التحقق البيومتري');
}

export async function enrollTeacherBiometric(deviceLabel: string): Promise<{ ok: boolean; device_label: string; created_at: string }> {
  const deviceId = getOrCreateDeviceId();
  const optionsRes = await apiFetch<{
    publicKey: {
      challenge: string;
      rp: { name: string; id: string };
      user: { id: string; name: string; displayName: string };
      pubKeyCredParams: PublicKeyCredentialParameters[];
      authenticatorSelection: AuthenticatorSelectionCriteria;
      timeout: number;
      attestation: AttestationConveyancePreference;
    };
  }>('/api/webauthn/register/options', {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId }),
  });

  const pk = optionsRes.publicKey;
  let credential: Credential | null = null;
  try {
    credential = await navigator.credentials.create({
      publicKey: {
        challenge: base64UrlToUint8Array(pk.challenge) as BufferSource,
        rp: pk.rp,
        user: {
          id: base64UrlToUint8Array(pk.user.id) as BufferSource,
          name: pk.user.name,
          displayName: pk.user.displayName,
        },
        pubKeyCredParams: pk.pubKeyCredParams,
        authenticatorSelection: pk.authenticatorSelection,
        timeout: pk.timeout,
        attestation: pk.attestation,
      },
    });
  } catch (err) {
    throw mapWebAuthnError(err);
  }

  if (!credential || !(credential instanceof PublicKeyCredential)) {
    throw new Error('لم يُرجع الجهاز استجابة تسجيل صالحة');
  }

  const response = credential.response as AuthenticatorAttestationResponse;
  const transports = typeof response.getTransports === 'function' ? response.getTransports() : [];

  return apiFetch('/api/webauthn/register/verify', {
    method: 'POST',
    body: JSON.stringify({
      device_id: deviceId,
      device_label: deviceLabel,
      challenge: pk.challenge,
      attestationObject: bufferToBase64Url(response.attestationObject),
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      transports,
    }),
  });
}

export async function verifyTeacherBiometric(
  actionScope: 'change_teacher_password' | 'reset_student_password' | 'recover_teacher_password' | 'unbind_device',
  identifier?: string
): Promise<{ verification_token: string; action_scope: string; expires_at: string }> {
  const deviceId = getOrCreateDeviceId();
  const optionsRes = await apiFetch<{
    publicKey: {
      challenge: string;
      rpId: string;
      timeout: number;
      userVerification: UserVerificationRequirement;
      allowCredentials: Array<{ id: string; type: 'public-key'; transports?: AuthenticatorTransport[] }>;
    };
  }>('/api/webauthn/assert/options', {
    method: 'POST',
    body: JSON.stringify({
      action_scope: actionScope,
      device_id: deviceId,
      identifier,
    }),
  });

  const pk = optionsRes.publicKey;
  let assertion: Credential | null = null;
  try {
    assertion = await navigator.credentials.get({
      publicKey: {
        challenge: base64UrlToUint8Array(pk.challenge) as BufferSource,
        rpId: pk.rpId,
        timeout: pk.timeout,
        userVerification: pk.userVerification,
        allowCredentials: pk.allowCredentials.map((c) => ({
          id: base64UrlToUint8Array(c.id) as BufferSource,
          type: c.type,
          transports: c.transports,
        })),
      },
    });
  } catch (err) {
    throw mapWebAuthnError(err);
  }

  if (!assertion || !(assertion instanceof PublicKeyCredential)) {
    throw new Error('لم يُرجع الجهاز استجابة تحقق صالحة');
  }

  const res = assertion.response as AuthenticatorAssertionResponse;
  return apiFetch('/api/webauthn/assert/verify', {
    method: 'POST',
    body: JSON.stringify({
      device_id: deviceId,
      challenge: pk.challenge,
      credentialId: bufferToBase64Url(assertion.rawId),
      authenticatorData: bufferToBase64Url(res.authenticatorData),
      clientDataJSON: bufferToBase64Url(res.clientDataJSON),
      signature: bufferToBase64Url(res.signature),
    }),
  });
}
