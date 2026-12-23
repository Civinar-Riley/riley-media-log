// 测试基础设施：内存 SQLite 适配成 Worker 里的 D1 接口
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MIGRATIONS = join(ROOT, 'migrations')

class MockStatement {
  constructor(db, sql, params = []) {
    this.db = db
    this.sql = sql
    this.params = params
  }

  bind(...params) {
    return new MockStatement(this.db, this.sql, params)
  }

  async first(column) {
    const row = this.db.prepare(this.sql).get(...this.params)
    if (!row) return null
    return column ? row[column] : row
  }

  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params) }
  }

  async run() {
    if (/\bRETURNING\b/i.test(this.sql)) {
      const rows = this.db.prepare(this.sql).all(...this.params)
      return {
        success: true,
        results: rows,
        meta: { changes: rows.length, last_row_id: Number(rows[0]?.id ?? 0) },
      }
    }
    const r = this.db.prepare(this.sql).run(...this.params)
    return {
      success: true,
      results: [],
      meta: { changes: Number(r.changes ?? 0), last_row_id: Number(r.lastInsertRowid ?? 0) },
    }
  }
}

class MockD1 {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:')
  }

  prepare(sql) {
    return new MockStatement(this.sqlite, sql)
  }

  async batch(statements) {
    this.sqlite.exec('BEGIN IMMEDIATE')
    try {
      const results = []
      for (const statement of statements) results.push(await statement.run())
      this.sqlite.exec('COMMIT')
      return results
    } catch (error) {
      this.sqlite.exec('ROLLBACK')
      throw error
    }
  }
}

export function createDb({ until = null } = {}) {
  const db = new MockD1()
  for (const file of readdirSync(MIGRATIONS).sort()) {
    if (!file.endsWith('.sql')) continue
    if (until && file > until) break
    db.sqlite.exec(readFileSync(join(MIGRATIONS, file), 'utf8'))
  }
  return db
}

export function applyMigration(db, file) {
  db.sqlite.exec(readFileSync(join(MIGRATIONS, file), 'utf8'))
}

export function insertItem(db, fields) {
  const now = new Date().toISOString()
  const row = {
    title: fields.title ?? '测试条目',
    category: fields.category ?? 'movie',
    pinyin: '',
    pinyin_initial: '',
    status: 'want',
    progress: '',
    regions: '[]',
    tags: '[]',
    authors: '[]',
    directors: '[]',
    actors: '[]',
    cover_url: '',
    channel: '',
    notes: '',
    review: '',
    created_at: now,
    updated_at: now,
    ...fields,
  }
  const cols = Object.keys(row)
  db.sqlite
    .prepare(`INSERT INTO items (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...cols.map((k) => row[k]))
  return Number(db.sqlite.prepare('SELECT last_insert_rowid() AS id').get().id)
}

export async function saveCategories(db, categories) {
  await db
    .prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    .bind('categories', JSON.stringify(categories))
    .run()
}
