export interface GendyPreparedStatement {
  bind(...values: unknown[]): GendyPreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface GendyDb {
  prepare(sql: string): GendyPreparedStatement;
  exec(sql: string): Promise<void>;
}

export interface GendyStorageObject {
  arrayBuffer(): Promise<ArrayBuffer>;
  contentType: string;
  size: number;
}

export interface GendyStorage {
  put(key: string, data: ArrayBuffer | Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<GendyStorageObject | null>;
  delete(key: string): Promise<void>;
}

export interface GendyRuntimeEnv {
  DB?: GendyDb;
  MEDIA?: GendyStorage;
  SESSION_SECRET?: string;
  TEACHER_SETUP_CODE?: string;
  WEBAUTHN_RP_NAME?: string;
  WEBAUTHN_RP_ID?: string;
  WEBAUTHN_ORIGIN?: string;
}
