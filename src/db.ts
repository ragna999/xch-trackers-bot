import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import initSqlJs, { type Database as SqlDatabase, type SqlJsStatic } from "sql.js";
import { jsonOrNull, nowIso, parseJson } from "./utils.js";
import type { ChatKind, ChatRecord, SeenEventRecord, WatchKind, WatchRecord, WatchStateRecord } from "./types.js";

type SqlValue = string | number | null;

export type WatchUpsertInput = {
  chatId: string;
  kind: WatchKind;
  target: string;
  meta?: Record<string, unknown>;
};

export type ChatUpsertInput = {
  chatId: string;
  chatType: ChatKind;
  title?: string | null;
  username?: string | null;
};

export class AppDatabase {
  private constructor(
    private readonly filePath: string,
    private readonly sql: SqlJsStatic,
    private readonly db: SqlDatabase
  ) {}

  static async open(filePath: string): Promise<AppDatabase> {
    const wasmPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "node_modules",
      "sql.js",
      "dist",
      "sql-wasm.wasm"
    );
    const sql = await initSqlJs({
      locateFile: () => wasmPath
    });

    await fs.mkdir(path.dirname(filePath), { recursive: true });

    const dbBytes = await fs
      .readFile(filePath)
      .catch(() => undefined);
    const db = dbBytes ? new sql.Database(new Uint8Array(dbBytes)) : new sql.Database();
    const appDb = new AppDatabase(filePath, sql, db);
    appDb.migrate();
    appDb.persist();
    return appDb;
  }

  private migrate(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS chats (
        chat_id TEXT PRIMARY KEY,
        chat_type TEXT NOT NULL,
        title TEXT,
        username TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS watches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        target TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        meta_json TEXT,
        UNIQUE(chat_id, kind, target)
      );
      CREATE TABLE IF NOT EXISTS watch_state (
        watch_id INTEGER PRIMARY KEY,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS seen_events (
        watch_id INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        event_id TEXT NOT NULL,
        seen_at TEXT NOT NULL,
        PRIMARY KEY (watch_id, event_type, event_id)
      );
    `);
  }

  async close(): Promise<void> {
    this.db.close();
  }

  private persist(): void {
    const data = Buffer.from(this.db.export());
    fsSync.writeFileSync(this.filePath, data);
  }

  private prepare(sql: string, params: SqlValue[] = []) {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    return stmt;
  }

  run(sql: string, params: SqlValue[] = []): void {
    const stmt = this.prepare(sql, params);
    try {
      while (stmt.step()) {
        // consume
      }
      this.persist();
    } finally {
      stmt.free();
    }
  }

  all<T extends Record<string, unknown>>(sql: string, params: SqlValue[] = []): T[] {
    const stmt = this.prepare(sql, params);
    const rows: T[] = [];
    try {
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  get<T extends Record<string, unknown>>(sql: string, params: SqlValue[] = []): T | undefined {
    return this.all<T>(sql, params)[0];
  }

  upsertChat(input: ChatUpsertInput): void {
    this.run(
      `
        INSERT INTO chats (chat_id, chat_type, title, username, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(chat_id) DO UPDATE SET
          chat_type = excluded.chat_type,
          title = excluded.title,
          username = excluded.username,
          updated_at = excluded.updated_at
      `,
      [input.chatId, input.chatType, input.title ?? null, input.username ?? null, nowIso()]
    );
  }

  ensureWatch(input: WatchUpsertInput): WatchRecord {
    const existing = this.get<WatchRecord>(
      `SELECT * FROM watches WHERE chat_id = ? AND kind = ? AND target = ?`,
      [input.chatId, input.kind, input.target]
    );
    const metaJson = jsonOrNull(input.meta ?? null);
    if (existing) {
      if (existing.active === 0) {
        this.run(
          `UPDATE watches SET active = 1, meta_json = ?, created_at = ? WHERE id = ?`,
          [metaJson, nowIso(), existing.id]
        );
        this.run(`DELETE FROM seen_events WHERE watch_id = ?`, [existing.id]);
      } else {
        this.run(`UPDATE watches SET meta_json = ? WHERE id = ?`, [metaJson, existing.id]);
      }
    } else {
      this.run(
        `INSERT INTO watches (chat_id, kind, target, active, created_at, meta_json) VALUES (?, ?, ?, 1, ?, ?)`,
        [input.chatId, input.kind, input.target, nowIso(), metaJson]
      );
    }
    const watch = this.get<WatchRecord>(
      `SELECT * FROM watches WHERE chat_id = ? AND kind = ? AND target = ?`,
      [input.chatId, input.kind, input.target]
    );
    if (!watch) {
      throw new Error("Failed to persist watch");
    }
    return watch;
  }

  removeWatch(chatId: string, kind: WatchKind, target: string): boolean {
    const watch = this.get<WatchRecord>(
      `SELECT * FROM watches WHERE chat_id = ? AND kind = ? AND target = ?`,
      [chatId, kind, target]
    );
    if (!watch) {
      return false;
    }
    this.run(`DELETE FROM seen_events WHERE watch_id = ?`, [watch.id]);
    this.run(`DELETE FROM watch_state WHERE watch_id = ?`, [watch.id]);
    this.run(`DELETE FROM watches WHERE id = ?`, [watch.id]);
    return true;
  }

  removeWatchesByKind(chatId: string, kind: WatchKind): void {
    const watches = this.all<WatchRecord>(
      `SELECT * FROM watches WHERE chat_id = ? AND kind = ?`,
      [chatId, kind]
    );
    for (const watch of watches) {
      this.run(`DELETE FROM seen_events WHERE watch_id = ?`, [watch.id]);
      this.run(`DELETE FROM watch_state WHERE watch_id = ?`, [watch.id]);
    }
    this.run(`DELETE FROM watches WHERE chat_id = ? AND kind = ?`, [chatId, kind]);
  }

  listWatches(chatId: string): WatchRecord[] {
    return this.all<WatchRecord>(`SELECT * FROM watches WHERE chat_id = ? AND active = 1 ORDER BY kind, target`, [chatId]);
  }

  listAllActiveWatches(kind?: WatchKind): WatchRecord[] {
    if (kind) {
      return this.all<WatchRecord>(`SELECT * FROM watches WHERE active = 1 AND kind = ? ORDER BY chat_id, target`, [kind]);
    }
    return this.all<WatchRecord>(`SELECT * FROM watches WHERE active = 1 ORDER BY kind, chat_id, target`);
  }

  getWatchState<T>(watchId: number, fallback: T): T {
    const row = this.get<WatchStateRecord>(`SELECT * FROM watch_state WHERE watch_id = ?`, [watchId]);
    return row ? parseJson<T>(row.state_json, fallback) : fallback;
  }

  setWatchState(watchId: number, state: unknown): void {
    this.run(
      `
        INSERT INTO watch_state (watch_id, state_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(watch_id) DO UPDATE SET
          state_json = excluded.state_json,
          updated_at = excluded.updated_at
      `,
      [watchId, JSON.stringify(state), nowIso()]
    );
  }

  hasSeenEvent(watchId: number, eventType: string, eventId: string): boolean {
    const row = this.get<SeenEventRecord>(
      `SELECT * FROM seen_events WHERE watch_id = ? AND event_type = ? AND event_id = ?`,
      [watchId, eventType, eventId]
    );
    return Boolean(row);
  }

  markSeenEvent(watchId: number, eventType: string, eventId: string): void {
    this.run(
      `
        INSERT OR IGNORE INTO seen_events (watch_id, event_type, event_id, seen_at)
        VALUES (?, ?, ?, ?)
      `,
      [watchId, eventType, eventId, nowIso()]
    );
  }

  getChat(chatId: string): ChatRecord | undefined {
    return this.get<ChatRecord>(`SELECT * FROM chats WHERE chat_id = ?`, [chatId]);
  }
}
