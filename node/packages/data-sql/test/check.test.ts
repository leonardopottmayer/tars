import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { betterSqlite3Database } from '../src/better-sqlite3.js'
import { sqlCheck } from '../src/index.js'

it('sqlCheck answers while the database does, and fails once it is closed', async () => {
  const db = new Database(':memory:')
  const check = sqlCheck(betterSqlite3Database(db))
  await expect(check()).resolves.toBeUndefined()
  db.close()
  await expect(check()).rejects.toThrow()
})
