import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import pg from 'pg'
import { env } from '../config.js'

const { Pool } = pg

export interface DbClient {
  driver: 'sqlite' | 'postgres'
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>
  execute(sql: string, params?: unknown[]): Promise<{ rowCount: number; lastInsertId?: number }>
  execRaw(sql: string): Promise<void>
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>
}

function sanitizeSqliteParam(value: unknown): SQLInputValue {
  if (value === undefined || value === null) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string') {
    return value
  }
  if (value instanceof Uint8Array) return value
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

function translatePgPlaceholders(sql: string, params: unknown[]): { sql: string; values: SQLInputValue[] } {
  const values: SQLInputValue[] = []
  const translated = sql.replace(/\$(\d+)/g, (_match, numStr) => {
    const idx = Number(numStr) - 1
    values.push(sanitizeSqliteParam(params[idx]))
    return '?'
  })
  return { sql: translated, values }
}

let sqliteInstance: DatabaseSync | null = null
let pgPoolInstance: pg.Pool | null = null
let dbInstance: DbClient | null = null

function createSqliteClient(sqlite: DatabaseSync): DbClient {
  const client: DbClient = {
    driver: 'sqlite',
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      const { sql: q, values } = translatePgPlaceholders(sql, params)
      const stmt = sqlite.prepare(q)
      const rows = stmt.all(...values) as T[]
      return rows
    },
    async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
      const { sql: q, values } = translatePgPlaceholders(sql, params)
      const stmt = sqlite.prepare(q)
      const row = stmt.get(...values) as T | undefined
      return row ?? null
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number; lastInsertId?: number }> {
      const { sql: q, values } = translatePgPlaceholders(sql, params)
      const stmt = sqlite.prepare(q)
      const result = stmt.run(...values)
      return {
        rowCount: Number(result.changes ?? 0),
        lastInsertId: result.lastInsertRowid !== undefined ? Number(result.lastInsertRowid) : undefined,
      }
    },
    async execRaw(sql: string): Promise<void> {
      sqlite.exec(sql)
    },
    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      sqlite.exec('BEGIN')
      try {
        const result = await fn(client)
        sqlite.exec('COMMIT')
        return result
      } catch (err) {
        sqlite.exec('ROLLBACK')
        throw err
      }
    },
  }
  return client
}

function createPgClientFromQueryable(queryable: pg.Pool | pg.PoolClient, pool?: pg.Pool): DbClient {
  const client: DbClient = {
    driver: 'postgres',
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      const res = await queryable.query(sql, params)
      return res.rows as T[]
    },
    async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
      const res = await queryable.query(sql, params)
      return (res.rows[0] as T | undefined) ?? null
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number; lastInsertId?: number }> {
      const res = await queryable.query(sql, params)
      return { rowCount: res.rowCount ?? 0 }
    },
    async execRaw(sql: string): Promise<void> {
      await queryable.query(sql)
    },
    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      if (!pool) {
        return fn(client)
      }
      const pgClient = await pool.connect()
      const txClient = createPgClientFromQueryable(pgClient)
      try {
        await pgClient.query('BEGIN')
        const result = await fn(txClient)
        await pgClient.query('COMMIT')
        return result
      } catch (err) {
        await pgClient.query('ROLLBACK')
        throw err
      } finally {
        pgClient.release()
      }
    },
  }
  return client
}

export function getDb(): DbClient {
  if (dbInstance) return dbInstance

  if (env.dbDriver === 'postgres') {
    pgPoolInstance = new Pool({
      connectionString: env.databaseUrl,
      max: 15,
      idleTimeoutMillis: 30_000,
    })
    dbInstance = createPgClientFromQueryable(pgPoolInstance, pgPoolInstance)
    return dbInstance
  }

  const resolvedPath = path.resolve(process.cwd(), env.sqlitePath)
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true })
  sqliteInstance = new DatabaseSync(resolvedPath)
  sqliteInstance.exec('PRAGMA journal_mode = WAL;')
  sqliteInstance.exec('PRAGMA foreign_keys = ON;')
  sqliteInstance.exec('PRAGMA busy_timeout = 5000;')
  dbInstance = createSqliteClient(sqliteInstance)
  return dbInstance
}

export async function closeDb(): Promise<void> {
  if (sqliteInstance) {
    sqliteInstance.close()
    sqliteInstance = null
  }
  if (pgPoolInstance) {
    await pgPoolInstance.end()
    pgPoolInstance = null
  }
  dbInstance = null
}

/**
 * Helper lintas driver untuk insert dan mengambil kolom `id` yang baru dibuat.
 */
export async function insertReturningId(
  db: DbClient,
  sqlWithoutReturning: string,
  params: unknown[],
): Promise<number> {
  if (db.driver === 'postgres') {
    const row = await db.queryOne<{ id: number }>(`${sqlWithoutReturning} RETURNING id`, params)
    return Number(row?.id ?? 0)
  }
  const result = await db.execute(sqlWithoutReturning, params)
  return Number(result.lastInsertId ?? 0)
}
