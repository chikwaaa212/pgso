import 'server-only'

import { PrismaClient } from '@prisma/client'

/**
 * Models that use soft delete (`deleted_at`). Reads are filtered so a deleted
 * row disappears from every registry, ledger, pick-list, report, and scan while
 * its history keeps resolving. Writes are untouched; callers that genuinely
 * need to see a deleted row pass `__withDeleted: true` in the query args.
 */
const SOFT_DELETE_MODELS = new Set(['Asset', 'InventoryItem'])
const SOFT_DELETE_READ_OPS = new Set([
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'findUnique',
  'findUniqueOrThrow',
  'count',
  'aggregate',
  'groupBy',
])

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function withSoftDeleteFilter(args: any): any {
  const next = { ...(args ?? {}) }
  const includeDeleted = next.__withDeleted === true
  if ('__withDeleted' in next) delete next.__withDeleted
  if (includeDeleted) return next
  return { ...next, where: { ...(next.where ?? {}), deleted_at: null } }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function softDeleteExtension(base: PrismaClient): any {
  return base.$extends({
    name: 'soft-delete',
    query: {
      $allModels: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async $allOperations({ model, operation, args, query }: any) {
          if (SOFT_DELETE_MODELS.has(model) && SOFT_DELETE_READ_OPS.has(operation)) {
            return query(withSoftDeleteFilter(args))
          }
          return query(args)
        },
      },
    },
  })
}

const prismaClientSingleton = () => {
  const base = new PrismaClient({ log: ['error', 'warn'] })
  const scoped = softDeleteExtension(base) as PrismaClient
  // Temporary per-query timing (PERF_TRACE=1 only — no-op otherwise).
  // Measures each Prisma model query; raw queries are timed at call sites.
  try {
    if (process.env.PERF_TRACE === '1') {
      return scoped.$extends({
        query: {
          $allModels: {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            async $allOperations({ model, operation, args, query }: any) {
              const t0 = Date.now()
              try {
                return await query(args)
              } finally {
                try {
                  console.log(`[perf prisma] ${model}.${operation}: ${Date.now() - t0}ms`)
                } catch {
                  /* ignore */
                }
              }
            },
          },
        },
      }) as unknown as PrismaClient
    }
  } catch {
    /* fall through to base client */
  }
  return scoped
}

type PrismaClientSingleton = ReturnType<typeof prismaClientSingleton>

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClientSingleton | undefined
}

const prisma = globalForPrisma.prisma ?? prismaClientSingleton()

export default prisma

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma
