import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { GendyDb, GendyPreparedStatement, GendyStorage, GendyStorageObject } from '../shared/db.ts';

export function createNodeSqliteAdapter(dbPath: string, migrationSqlPath: string): GendyDb {
  const dir = path.dirname(path.resolve(dbPath));
  fs.mkdirSync(dir, { recursive: true });
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('PRAGMA journal_mode = WAL;');

  // Upgrade existing databases created before Baccalaureate grades were added
  const tableRow = sqlite
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'grades'`)
    .get() as { sql?: string } | undefined;
  const bacMigrationPath = path.join(path.dirname(path.resolve(migrationSqlPath)), '0002_add_baccalaureate.sql');
  if (tableRow?.sql && !tableRow.sql.includes('baccalaureate') && fs.existsSync(bacMigrationPath)) {
    sqlite.exec(fs.readFileSync(bacMigrationPath, 'utf-8'));
  }

  if (fs.existsSync(migrationSqlPath)) {
    const sql = fs.readFileSync(migrationSqlPath, 'utf-8');
    sqlite.exec(sql);
  }

  const extraMigrationPath = path.join(path.dirname(path.resolve(migrationSqlPath)), '0003_extra_attempts.sql');
  if (fs.existsSync(extraMigrationPath)) {
    sqlite.exec(fs.readFileSync(extraMigrationPath, 'utf-8'));
  }

  const examCols = sqlite.prepare(`PRAGMA table_info(exams)`).all() as Array<{ name: string }>;
  const examKindMigrationPath = path.join(path.dirname(path.resolve(migrationSqlPath)), '0004_exam_kind.sql');
  if (examCols.length > 0 && !examCols.some((c) => c.name === 'exam_kind') && fs.existsSync(examKindMigrationPath)) {
    sqlite.exec(fs.readFileSync(examKindMigrationPath, 'utf-8'));
  }

  const sessionCols = sqlite.prepare(`PRAGMA table_info(sessions)`).all() as Array<{ name: string }>;
  const monitoringMigrationPath = path.join(path.dirname(path.resolve(migrationSqlPath)), '0005_monitoring.sql');
  if (sessionCols.length > 0 && !sessionCols.some((c) => c.name === 'last_seen_at') && fs.existsSync(monitoringMigrationPath)) {
    sqlite.exec(fs.readFileSync(monitoringMigrationPath, 'utf-8'));
  }

  const d1MediaMigrationPath = path.join(path.dirname(path.resolve(migrationSqlPath)), '0006_d1_media_fallback.sql');
  if (fs.existsSync(d1MediaMigrationPath)) {
    sqlite.exec(fs.readFileSync(d1MediaMigrationPath, 'utf-8'));
  }

  function wrapStatement(sql: string, boundValues: unknown[] = []): GendyPreparedStatement {
    return {
      bind(...values: unknown[]) {
        return wrapStatement(sql, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...(boundValues as (string | number | bigint | Uint8Array | null)[])) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
        const stmt = sqlite.prepare(sql);
        const rows = stmt.all(...(boundValues as (string | number | bigint | Uint8Array | null)[])) as T[];
        return { results: rows };
      },
      async run(): Promise<{ success: boolean; meta?: { changes?: number } }> {
        const stmt = sqlite.prepare(sql);
        const result = stmt.run(...(boundValues as (string | number | bigint | Uint8Array | null)[]));
        return { success: true, meta: { changes: Number(result.changes ?? 0) } };
      },
    };
  }

  return {
    prepare(sql: string) {
      return wrapStatement(sql);
    },
    async exec(sql: string) {
      sqlite.exec(sql);
    },
  };
}

export function createLocalMediaAdapter(mediaDir: string): GendyStorage {
  const baseDir = path.resolve(mediaDir);
  fs.mkdirSync(baseDir, { recursive: true });

  function safeResolve(key: string): string {
    const resolved = path.resolve(baseDir, key);
    if (!resolved.startsWith(baseDir + path.sep)) {
      throw new Error('Invalid media storage key');
    }
    return resolved;
  }

  return {
    async put(key, data, contentType) {
      const target = safeResolve(key);
      const buf = data instanceof ArrayBuffer ? Buffer.from(data) : Buffer.from(data);
      fs.writeFileSync(target, buf);
      fs.writeFileSync(`${target}.meta.json`, JSON.stringify({ contentType, size: buf.byteLength }));
    },
    async get(key): Promise<GendyStorageObject | null> {
      const target = safeResolve(key);
      if (!fs.existsSync(target)) return null;
      const metaPath = `${target}.meta.json`;
      let contentType = 'application/octet-stream';
      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as { contentType?: string };
          if (meta.contentType) contentType = meta.contentType;
        } catch {
          // ignore
        }
      }
      const buffer = fs.readFileSync(target);
      return {
        arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
        contentType,
        size: buffer.byteLength,
      };
    },
    async delete(key) {
      const target = safeResolve(key);
      if (fs.existsSync(target)) fs.unlinkSync(target);
      if (fs.existsSync(`${target}.meta.json`)) fs.unlinkSync(`${target}.meta.json`);
    },
  };
}
