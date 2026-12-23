import { handleApiRequest } from '../../shared/api.ts';
import type { GendyDb, GendyRuntimeEnv, GendyStorage, GendyStorageObject } from '../../shared/db.ts';

interface CfEnv {
  DB?: D1DatabaseLike;
  MEDIA?: R2BucketLike;
  SESSION_SECRET?: string;
  TEACHER_SETUP_CODE?: string;
  WEBAUTHN_RP_NAME?: string;
  WEBAUTHN_RP_ID?: string;
  WEBAUTHN_ORIGIN?: string;
}

interface D1PreparedLike {
  bind(...values: unknown[]): D1PreparedLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

interface D1DatabaseLike {
  prepare(sql: string): D1PreparedLike;
  exec(sql: string): Promise<unknown>;
}

interface R2ObjectLike {
  arrayBuffer(): Promise<ArrayBuffer>;
  size: number;
  httpMetadata?: { contentType?: string };
}

interface R2BucketLike {
  put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<R2ObjectLike | null>;
  delete(key: string): Promise<void>;
}

function createR2Adapter(bucket: R2BucketLike): GendyStorage {
  return {
    async put(key, data, contentType) {
      await bucket.put(key, data, { httpMetadata: { contentType } });
    },
    async get(key): Promise<GendyStorageObject | null> {
      const obj = await bucket.get(key);
      if (!obj) return null;
      return {
        arrayBuffer: () => obj.arrayBuffer(),
        contentType: obj.httpMetadata?.contentType || 'application/octet-stream',
        size: obj.size,
      };
    },
    async delete(key) {
      await bucket.delete(key);
    },
  };
}

function createD1Adapter(db: D1DatabaseLike): GendyDb {
  return {
    prepare(sql: string) {
      return db.prepare(sql);
    },
    async exec(sql: string) {
      await db.exec(sql);
    },
  };
}

export const onRequest = async (context: { request: Request; env: CfEnv }): Promise<Response> => {
  const runtimeEnv: GendyRuntimeEnv = {
    DB: context.env.DB ? createD1Adapter(context.env.DB) : undefined,
    MEDIA: context.env.MEDIA ? createR2Adapter(context.env.MEDIA) : undefined,
    SESSION_SECRET: context.env.SESSION_SECRET,
    TEACHER_SETUP_CODE: context.env.TEACHER_SETUP_CODE,
    WEBAUTHN_RP_NAME: context.env.WEBAUTHN_RP_NAME,
    WEBAUTHN_RP_ID: context.env.WEBAUTHN_RP_ID,
    WEBAUTHN_ORIGIN: context.env.WEBAUTHN_ORIGIN,
  };
  return handleApiRequest(context.request, runtimeEnv);
};
