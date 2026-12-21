import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const schema = readFileSync(fileURLToPath(new URL('../migrations/0001_init.sql', import.meta.url)), 'utf8');

class SqliteStatement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    this.params = [];
  }

  bind(...params) {
    this.params = params;
    return this;
  }

  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params) };
  }

  async first() {
    return this.db.prepare(this.sql).get(...this.params) ?? null;
  }

  async run() {
    const result = this.db.prepare(this.sql).run(...this.params);
    return {
      success: true,
      meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) },
    };
  }
}

/** Минимальная реализация D1 для тестов на настоящем SQLite из Node 24. */
export class SqliteD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(schema);
  }

  prepare(sql) {
    return new SqliteStatement(this.db, sql);
  }

  async batch(statements) {
    // В продакшене batch не используется, но обёртка пригодится для проверок.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      this.db.exec('COMMIT');
      return results;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  all(sql, ...params) {
    return this.db.prepare(sql).all(...params);
  }

  first(sql, ...params) {
    return this.db.prepare(sql).get(...params) ?? null;
  }

  close() {
    this.db.close();
  }
}

/** Подменяет Telegram Bot API и записывает только метод и параметры вызова. */
export function installTelegramMock() {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const address = String(url);
    const method = address.split('/').pop();
    const params = init.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method, params });
    if (method === 'getMe') {
      return new Response(JSON.stringify({ ok: true, result: { id: 999, is_bot: true, username: 'test_bot' } }));
    }
    if (method === 'getWebhookInfo') {
      return new Response(
        JSON.stringify({
          ok: true,
          result: { url: params.url || 'https://worker.example/telegram/webhook', pending_update_count: 0 },
        }),
      );
    }
    if (method === 'sendMessage' || method === 'editMessageText') {
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    }
    return new Response(JSON.stringify({ ok: true, result: true }));
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}
