import { unitOfWork } from '@leonardopottmayer/tars-data'
import { type SqlDialect, templateStrings } from './dialects.js'
import type { SqlDatabase } from './database.js'

/** What Tars uses of a Prisma transaction client, so any generated client fits. */
export interface PrismaTransaction {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>
}

/** What Tars uses of a Prisma client. */
export interface PrismaClientLike<Tx extends PrismaTransaction> {
  $transaction<T>(work: (tx: Tx) => Promise<T>, options?: { maxWait?: number; timeout?: number; isolationLevel?: string }): Promise<T>
}

/**
 * Any database through Prisma, with interactive transactions: repositories use the transaction client from
 * `unitOfWork.transaction()`. Prisma ends an interactive transaction after 5 s by default: raise `timeout` for
 * longer units of work.
 */
export function prismaDatabase<Tx extends PrismaTransaction>(
  prisma: PrismaClientLike<Tx>,
  dialect: SqlDialect,
  options?: { maxWait?: number; timeout?: number; isolationLevel?: string },
): SqlDatabase<Tx> {
  return {
    dialect,
    unitOfWork: unitOfWork((work) => prisma.$transaction(work, options)),
    executor: (tx) => ({
      query: async (sql, params) =>
        returnsRows(sql)
          ? await tx.$queryRaw<Record<string, unknown>[]>(templateStrings(sql), ...params)
          : (await tx.$executeRaw(templateStrings(sql), ...params), []),
    }),
  }
}

export const returnsRows = (sql: string) => /^\s*select\b/i.test(sql)
