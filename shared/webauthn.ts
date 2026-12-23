import { base64UrlToBytes, bytesToBase64Url, bytesToUtf8, constantTimeEqual, sha256, utf8ToBytes } from './crypto.ts';

/**
 * Pure TypeScript CBOR decoder & WebAuthn verifier built solely on Web Crypto API.
 * Compatible with both Cloudflare Workers and Node.js 22 without native addons.
 */

type CborValue =
  | number
  | string
  | Uint8Array
  | boolean
  | null
  | CborValue[]
  | Map<number | string, CborValue>;

class CborReader {
  private view: DataView;
  private bytes: Uint8Array;
  public offset = 0;

  constructor(data: Uint8Array) {
    this.bytes = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  private readUint(ai: number): number {
    if (ai < 24) return ai;
    if (ai === 24) {
      const v = this.view.getUint8(this.offset);
      this.offset += 1;
      return v;
    }
    if (ai === 25) {
      const v = this.view.getUint16(this.offset, false);
      this.offset += 2;
      return v;
    }
    if (ai === 26) {
      const v = this.view.getUint32(this.offset, false);
      this.offset += 4;
      return v;
    }
    if (ai === 27) {
      const high = this.view.getUint32(this.offset, false);
      const low = this.view.getUint32(this.offset + 4, false);
      this.offset += 8;
      return high * 0x100000000 + low;
    }
    throw new Error('Unsupported CBOR integer length');
  }

  public read(): CborValue {
    const initial = this.view.getUint8(this.offset++);
    const major = initial >> 5;
    const ai = initial & 0x1f;

    switch (major) {
      case 0:
        return this.readUint(ai);
      case 1:
        return -1 - this.readUint(ai);
      case 2: {
        const len = this.readUint(ai);
        const slice = this.bytes.subarray(this.offset, this.offset + len);
        this.offset += len;
        return new Uint8Array(slice);
      }
      case 3: {
        const len = this.readUint(ai);
        const slice = this.bytes.subarray(this.offset, this.offset + len);
        this.offset += len;
        return bytesToUtf8(slice);
      }
      case 4: {
        const len = this.readUint(ai);
        const arr: CborValue[] = [];
        for (let i = 0; i < len; i++) arr.push(this.read());
        return arr;
      }
      case 5: {
        const len = this.readUint(ai);
        const map = new Map<number | string, CborValue>();
        for (let i = 0; i < len; i++) {
          const k = this.read();
          const v = this.read();
          if (typeof k === 'number' || typeof k === 'string') {
            map.set(k, v);
          }
        }
        return map;
      }
      case 7: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22 || ai === 23) return null;
        throw new Error('Unsupported CBOR simple value');
      }
      default:
        throw new Error(`Unsupported CBOR major type: ${major}`);
    }
  }
}

export interface ParsedAuthData {
  rpIdHash: Uint8Array;
  flags: number;
  userPresent: boolean;
  userVerified: boolean;
  attestedCredentialData: boolean;
  signCount: number;
  aaguidHex: string | null;
  credentialId: Uint8Array | null;
  credentialPublicKeyCbor: Uint8Array | null;
}

export function parseAuthenticatorData(authData: Uint8Array): ParsedAuthData {
  if (authData.length < 37) {
    throw new Error('بيانات المصادقة غير مكتملة');
  }
  const rpIdHash = authData.subarray(0, 32);
  const flags = authData[32];
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  const attestedCredentialData = (flags & 0x40) !== 0;
  const view = new DataView(authData.buffer, authData.byteOffset, authData.byteLength);
  const signCount = view.getUint32(33, false);

  let aaguidHex: string | null = null;
  let credentialId: Uint8Array | null = null;
  let credentialPublicKeyCbor: Uint8Array | null = null;

  if (attestedCredentialData) {
    if (authData.length < 55) {
      throw new Error('بيانات المفتاح العام غير مكتملة');
    }
    const aaguid = authData.subarray(37, 53);
    aaguidHex = Array.from(aaguid)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const credIdLen = view.getUint16(53, false);
    const credStart = 55;
    const credEnd = credStart + credIdLen;
    if (authData.length < credEnd) {
      throw new Error('طول معرّف المفتاح غير صالح');
    }
    credentialId = authData.subarray(credStart, credEnd);
    const keySlice = authData.subarray(credEnd);
    const reader = new CborReader(keySlice);
    reader.read();
    credentialPublicKeyCbor = keySlice.subarray(0, reader.offset);
  }

  return {
    rpIdHash,
    flags,
    userPresent,
    userVerified,
    attestedCredentialData,
    signCount,
    aaguidHex,
    credentialId,
    credentialPublicKeyCbor,
  };
}

export interface ParsedRegistrationResult {
  credentialId: string;
  publicKeyCborBase64Url: string;
  algorithm: number;
  signCount: number;
  aaguid: string | null;
}

function validateClientData(
  clientDataBytes: Uint8Array,
  expectedType: 'webauthn.create' | 'webauthn.get',
  expectedChallenge: string,
  expectedOrigins: string[]
): void {
  const clientData = JSON.parse(bytesToUtf8(clientDataBytes)) as {
    type?: string;
    challenge?: string;
    origin?: string;
  };
  if (clientData.type !== expectedType) {
    throw new Error('نوع استجابة WebAuthn غير مطابق');
  }
  if (!clientData.challenge || clientData.challenge !== expectedChallenge) {
    throw new Error('تحدي التحقق غير مطابق أو منتهي الصلاحية');
  }
  if (!clientData.origin || !expectedOrigins.includes(clientData.origin)) {
    throw new Error(`النطاق غير مصرح به للتحقق البيومتري: ${clientData.origin ?? 'unknown'}`);
  }
}

export async function verifyRegistrationResponse(params: {
  attestationObjectB64Url: string;
  clientDataJSONB64Url: string;
  expectedChallenge: string;
  expectedOrigins: string[];
  expectedRpId: string;
}): Promise<ParsedRegistrationResult> {
  const clientDataBytes = base64UrlToBytes(params.clientDataJSONB64Url);
  validateClientData(clientDataBytes, 'webauthn.create', params.expectedChallenge, params.expectedOrigins);

  const attestationBytes = base64UrlToBytes(params.attestationObjectB64Url);
  const attReader = new CborReader(attestationBytes);
  const attObj = attReader.read();
  if (!(attObj instanceof Map)) {
    throw new Error('تنسيق attestationObject غير صالح');
  }
  const authData = attObj.get('authData');
  if (!(authData instanceof Uint8Array)) {
    throw new Error('لم يتم العثور على authData في الاستجابة');
  }

  const parsed = parseAuthenticatorData(authData);
  const expectedRpHash = await sha256(utf8ToBytes(params.expectedRpId));
  if (!constantTimeEqual(parsed.rpIdHash, expectedRpHash)) {
    throw new Error('معرّف النطاق (RP ID) لا يطابق هذا الموقع');
  }
  if (!parsed.userPresent) {
    throw new Error('لم يتم تأكيد حضور المستخدم على الجهاز');
  }
  if (!parsed.userVerified) {
    throw new Error('يتطلب التحقق تفعيل البصمة أو بصمة الوجه (User Verification)');
  }
  if (!parsed.credentialId || !parsed.credentialPublicKeyCbor) {
    throw new Error('لم يُرجع الجهاز مفتاحًا عامًا صالحًا');
  }

  const coseReader = new CborReader(parsed.credentialPublicKeyCbor);
  const coseKey = coseReader.read();
  if (!(coseKey instanceof Map)) {
    throw new Error('تنسيق COSE public key غير صالح');
  }
  const alg = coseKey.get(3);
  if (typeof alg !== 'number' || (alg !== -7 && alg !== -257)) {
    throw new Error('خوارزمية التوقيع غير مدعومة (المدعوم: ES256 و RS256)');
  }

  return {
    credentialId: bytesToBase64Url(parsed.credentialId),
    publicKeyCborBase64Url: bytesToBase64Url(parsed.credentialPublicKeyCbor),
    algorithm: alg,
    signCount: parsed.signCount,
    aaguid: parsed.aaguidHex,
  };
}

function derToRawEcdsaSignature(derSig: Uint8Array, coordinateSize = 32): Uint8Array {
  let offset = 0;
  if (derSig[offset++] !== 0x30) throw new Error('توقيع ECDSA غير صالح (DER header)');
  let seqLen = derSig[offset++];
  if (seqLen & 0x80) {
    const lenBytes = seqLen & 0x7f;
    seqLen = 0;
    for (let i = 0; i < lenBytes; i++) seqLen = (seqLen << 8) | derSig[offset++];
  }
  if (derSig[offset++] !== 0x02) throw new Error('توقيع ECDSA غير صالح (r tag)');
  const rLen = derSig[offset++];
  let r = derSig.subarray(offset, offset + rLen);
  offset += rLen;
  if (derSig[offset++] !== 0x02) throw new Error('توقيع ECDSA غير صالح (s tag)');
  const sLen = derSig[offset++];
  let s = derSig.subarray(offset, offset + sLen);

  while (r.length > coordinateSize && r[0] === 0) r = r.subarray(1);
  while (s.length > coordinateSize && s[0] === 0) s = s.subarray(1);

  const out = new Uint8Array(coordinateSize * 2);
  out.set(r, coordinateSize - r.length);
  out.set(s, coordinateSize * 2 - s.length);
  return out;
}

async function importCosePublicKey(publicKeyCbor: Uint8Array): Promise<{ key: CryptoKey; alg: number }> {
  const reader = new CborReader(publicKeyCbor);
  const coseKey = reader.read();
  if (!(coseKey instanceof Map)) throw new Error('مفتاح COSE غير صالح');
  const kty = coseKey.get(1);
  const alg = coseKey.get(3);

  if (kty === 2 && alg === -7) {
    // EC2 / P-256 / ES256
    const x = coseKey.get(-2);
    const y = coseKey.get(-3);
    if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array)) {
      throw new Error('إحداثيات المفتاح البيضاوي مفقودة');
    }
    const key = await crypto.subtle.importKey(
      'jwk',
      {
        kty: 'EC',
        crv: 'P-256',
        x: bytesToBase64Url(x),
        y: bytesToBase64Url(y),
        ext: true,
      },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    return { key, alg: -7 };
  }

  if (kty === 3 && alg === -257) {
    // RSA / RS256
    const n = coseKey.get(-1);
    const e = coseKey.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array)) {
      throw new Error('معاملات مفتاح RSA مفقودة');
    }
    const key = await crypto.subtle.importKey(
      'jwk',
      {
        kty: 'RSA',
        n: bytesToBase64Url(n),
        e: bytesToBase64Url(e),
        ext: true,
      },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    return { key, alg: -257 };
  }

  throw new Error('نوع المفتاح العام غير مدعوم');
}

export async function verifyAssertionResponse(params: {
  authenticatorDataB64Url: string;
  clientDataJSONB64Url: string;
  signatureB64Url: string;
  expectedChallenge: string;
  expectedOrigins: string[];
  expectedRpId: string;
  storedPublicKeyCborB64Url: string;
  previousSignCount: number;
}): Promise<{ newSignCount: number }> {
  const clientDataBytes = base64UrlToBytes(params.clientDataJSONB64Url);
  validateClientData(clientDataBytes, 'webauthn.get', params.expectedChallenge, params.expectedOrigins);

  const authDataBytes = base64UrlToBytes(params.authenticatorDataB64Url);
  const parsed = parseAuthenticatorData(authDataBytes);

  const expectedRpHash = await sha256(utf8ToBytes(params.expectedRpId));
  if (!constantTimeEqual(parsed.rpIdHash, expectedRpHash)) {
    throw new Error('معرّف النطاق (RP ID) لا يطابق هذا الموقع');
  }
  if (!parsed.userPresent) {
    throw new Error('لم يتم تأكيد حضور المستخدم على الجهاز');
  }
  if (!parsed.userVerified) {
    throw new Error('يتطلب هذا الإجراء التحقق الحيوي (بصمة الوجه/الإصبع)');
  }

  // Prevent cloned authenticators when counter is supported
  if (params.previousSignCount > 0 || parsed.signCount > 0) {
    if (parsed.signCount <= params.previousSignCount) {
      throw new Error('تم رصد عدّاد توقيع غير متصاعد — قد يكون الجهاز مستنسخًا');
    }
  }

  const clientDataHash = await sha256(clientDataBytes);
  const signedPayload = new Uint8Array(authDataBytes.length + clientDataHash.length);
  signedPayload.set(authDataBytes, 0);
  signedPayload.set(clientDataHash, authDataBytes.length);

  const publicKeyCbor = base64UrlToBytes(params.storedPublicKeyCborB64Url);
  const { key, alg } = await importCosePublicKey(publicKeyCbor);
  const signatureBytes = base64UrlToBytes(params.signatureB64Url);

  let valid = false;
  if (alg === -7) {
    const rawSig = derToRawEcdsaSignature(signatureBytes, 32);
    valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      rawSig as BufferSource,
      signedPayload as BufferSource
    );
  } else if (alg === -257) {
    valid = await crypto.subtle.verify(
      { name: 'RSASSA-PKCS1-v1_5' },
      key,
      signatureBytes as BufferSource,
      signedPayload as BufferSource
    );
  }

  if (!valid) {
    throw new Error('فشل التحقق التشفيري من توقيع بصمة المعلم');
  }

  return { newSignCount: parsed.signCount };
}
