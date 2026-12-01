/**
 * Wipe every public table except the stock titles (account_catalog,
 * stock_types) and the Super Admin account(s) — profiles + Supabase auth users.
 *
 * Run: npx tsx scripts/wipe-keep-stock-titles-admin.ts
 */
import { createClient } from '@supabase/supabase-js'
import { PrismaClient } from '@prisma/client'
import { config } from 'dotenv'
import { resolve } from 'path'

config({ path: resolve(process.cwd(), '.env.local') })

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)
const prisma = new PrismaClient()

/** Kept whole: stock titles and account rows. */
const KEEP_TABLES = new Set(['profiles', 'account_catalog', 'stock_types'])

async function main() {
  const admins = await prisma.profile.findMany({
    where: { role: 'super_admin' },
    select: { id: true, full_name: true, role: true },
  })
  if (admins.length === 0) {
    throw new Error(
      'No super_admin profile found — aborting so the only admin account is not deleted.'
    )
  }
  const keepIds = admins.map((a) => a.id)
  const keep = new Set(keepIds)
  console.log(`keeping ${admins.length} admin account(s):`)
  for (const a of admins) console.log(`  - ${a.full_name ?? '(no name)'} (${a.id})`)

  // ── 1. Truncate every data table (FK-safe via CASCADE). ────────────────
  const tableRows = await prisma.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  `
  const tables = tableRows
    .map((r) => r.tablename)
    .filter((t) => !KEEP_TABLES.has(t))

  if (tables.length > 0) {
    const list = tables
      .map((t) => `"${t.replace(/"/g, '""')}"`)
      .join(', ')
    console.log(`\ntruncating ${tables.length} table(s)…`)
    await prisma.$executeRawUnsafe(
      `TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`
    )
    for (const t of tables) console.log(`  cleared: ${t}`)
  }

  // ── 2. Delete every non-admin profile. ─────────────────────────────────
  const delProfiles = await prisma.profile.deleteMany({
    where: { id: { notIn: keepIds } },
  })
  console.log(`\nprofiles deleted: ${delProfiles.count}`)

  // ── 3. Delete every Supabase auth user except the admins. ──────────────
  const allUsers: Array<{ id: string; email?: string }> = []
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage: 1000,
    })
    if (error) throw new Error(`listUsers failed: ${error.message}`)
    allUsers.push(...data.users)
    if (data.users.length < 1000) break
  }

  let authDeleted = 0
  for (const u of allUsers) {
    if (keep.has(u.id)) continue
    const { error } = await supabaseAdmin.auth.admin.deleteUser(u.id)
    if (error) console.error(`  delete auth user ${u.email} failed: ${error.message}`)
    else authDeleted += 1
  }
  console.log(`auth users deleted: ${authDeleted}`)

  // ── 4. Summary ─────────────────────────────────────────────────────────
  const [accountCatalog, stockTypes, profiles] = await Promise.all([
    prisma.accountCatalog.count(),
    prisma.stockType.count(),
    prisma.profile.count(),
  ])
  console.log('\nkept:')
  console.log(`  account_catalog: ${accountCatalog}`)
  console.log(`  stock_types: ${stockTypes}`)
  console.log(`  profiles (admin): ${profiles}`)
  console.log('\nDONE — only stock titles and the admin account remain.')
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('WIPE FAILED:', e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
