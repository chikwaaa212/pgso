# Security & Access Control — Panel Q&A Guide

Plain-language reference for defending the security design of **PGSO-PSMS**.
Every claim here maps to code in this repository (see the evidence table at the end).

> **One-sentence answer if you only get one question:**
> "We use Supabase Auth for identity, three roles enforced in both middleware and every server action, ownership scoping so personnel only touch their own records, Prisma parameterized queries for all database access, and an audit log plus idempotency keys for every critical write. Nothing sensitive is exposed on the public QR endpoint."

---

## 1. Security at a glance

| Layer | What we use | Why it matters |
| --- | --- | --- |
| **Identity** | Supabase Auth (email + password + 8-digit OTP verification) | Proves who the user is before any data is returned |
| **Account approval** | New accounts start as `pending`; only Super Admin can activate | Stops anyone from self-registering into a government system |
| **Route gate** | `middleware.ts` checks session + role + status on every request | Blocks wrong-portal access before a page renders |
| **Action gate** | `requireSuperAdmin`, `requireEmployee`, `requirePersonnelScope` at the top of every server action | The UI can be bypassed; the server cannot |
| **Ownership** | `personnel-scope.ts` filters by `created_by` / `received_by` / `inspector_id` | Personnel see their own work, not everyone's |
| **Database** | Prisma ORM with parameterized queries over TLS | Blocks SQL injection; no raw string-built SQL |
| **Public data** | Explicit field allowlist on `/api/public/assets/[id]` | QR scanning works without leaking costs or assignees |
| **Duplicate writes** | `IdempotencyKey` table (`idempotency.ts`) | Double-clicks cannot double-stock or double-issue |
| **Accountability** | `AuditLog` table (`audit.ts`) | Every state change is attributable to a user |
| **Error hygiene** | `db-errors.ts`, `idempotency.ts` map internals to safe messages | No hostnames, project IDs, or stack traces reach the UI |

---

## 2. Who can do what (role-based access control)

Three roles, three portals. The mapping lives in `middleware.ts` and is repeated in server-side guards.

| Role | Portal | Can see | Can change |
| --- | --- | --- | --- |
| `super_admin` | `/super-admin/*` | Everything | Users, master data, plus deliveries/inspections **they personally logged** |
| `pgso_personnel` | `/personnel/*` | Their own records + shared pools (asset registry, stock quantities, request queue, master data) | Records they created/own |
| `employee` | `/employee/*` | Only their own assets, documents, requests, repairs | Their own profile and requests |

### The four enforcement points

1. **Middleware (edge gate).** `middleware.ts` verifies the session, loads `role` + `status`, and redirects:
   - not signed in → `/login?next=...`
   - `pending` or `inactive` → signed out and sent to `/login?notice=...`
   - wrong portal (e.g. employee opening `/super-admin`) → redirected to `/`
2. **Server-side role guard.** Pages and server actions call `requireSuperAdmin()` / `requireEmployee()` / `requirePersonnelScope()`. These throw on failure — they never "return null and continue".
3. **Ownership filter.** `getPersonnelScope()` returns `isSuperAdmin` (skip owner filter) or `isPersonnel` (filter to own rows) or `isEmpty` (fail closed).
4. **Per-row check.** For the admin delivery/inspection exception, the action re-checks `received_by !== userId` and rejects — the UI's `mine` flag alone is not trusted.

### Why both middleware *and* actions?

A common panel question: *"If middleware already blocks them, why check again?"*

Because middleware is a convenience gate, not a security boundary. Server Actions and route handlers can be invoked directly by anyone who knows the endpoint. The rule in this codebase is: **the action is the authority, middleware is the fast path.** That is defense in depth.

---

## 3. Authentication — how login and registration work

### Sign-up flow (self-registration is not self-approval)

1. User submits name, email, password, role.
2. Password must be at least 6 characters (`auth.ts`).
3. Supabase sends an **8-digit OTP / confirmation link** — this proves the person owns the email.
4. The profile row is created with `status = 'pending'`.
5. If Supabase already issued a session, the app **immediately revokes it** — a pending account must not browse anything.
6. A **Super Admin** reviews and activates the account.
7. Only then does sign-in succeed.

So the chain is: **email ownership → admin approval → active account → access.** Registration is idempotent too (`auth:signup` key), so a double-submit cannot create two profiles.

### Login flow

- Supabase `signInWithPassword`; unconfirmed email returns a friendly "verify first" message instead of a raw provider error.
- The session lives in cookies managed by `@supabase/ssr`; the app never copies the raw token into client state or `localStorage`. Cookies are `Secure` on HTTPS deployments, and the authentication decision is always made **server-side** from the verified token.
- Middleware verifies the JWT locally via `getClaims()` when asymmetric signing keys are available; it falls back to `getUser()` (a server round-trip) otherwise. Both are server-side verification — the app never trusts a cookie payload blindly.

### Sign-out and deactivation

- Logout clears the Supabase session and best-effort clears the cached role.
- Deactivation takes effect within **60 seconds maximum** because of the role cache TTL, and immediately on the next cold request. That bound is deliberate and documented in `middleware.ts`.

---

## 4. Data protection

### In transit

- The app is served over **HTTPS** in deployment.
- Supabase requires **TLS** for Postgres connections; `DATABASE_URL` / `DIRECT_URL` are server-only environment variables.
- Session cookies are issued and refreshed by Supabase's SSR helper; authorization is always re-derived on the server from the verified token, never from client-side state.

### At rest

- Data lives in **Supabase-managed PostgreSQL**, which encrypts storage at the provider level.
- The browser never gets direct database credentials. All reads and writes go through the Next.js server.
- Service-role keys are used only on the server (`SUPABASE_SERVICE_ROLE_KEY` is never prefixed with `NEXT_PUBLIC_`).
- `.env`, `.env.local`, `.next`, logs, and service-role keys are excluded from version control.

### Against injection

- **Prisma is the single data-access layer.** Every query is parameterized by the ORM — no user string is concatenated into SQL.
- Raw SQL exists only for a few **paginated/aggregated reads and config loads**, and those use Prisma's tagged template (`$queryRaw\`...\``) with interpolated values, which are still parameterized.
- Numeric input is parsed and clamped before it reaches the database (e.g. procurement settings are run through `sanitizeSettings`).

### Against script injection (XSS)

- React escapes all interpolated text by default.
- There is exactly one `dangerouslySetInnerHTML` use in the codebase, and it renders **CSS custom properties built from static theme config** in `components/ui/chart.tsx` — not user input.
- No `eval`, no dynamic code execution from uploaded files.

### Against cross-site request forgery (CSRF)

- Mutations are **Next.js Server Actions**, which Next.js protects with same-origin checks and non-guessable action IDs.
- The session cookie is scoped to the app origin.
- Exports are `GET` route handlers with no side effects.

---

## 5. The public QR endpoint — what is deliberately exposed

`/api/public/assets/[id]` exists so a person with no account can scan a government property tag and see what the item is.

**Returned:** id, property number, QR code, account code, article, description, category, status, condition, location, quantity, unit, date acquired.

**Never returned:** total cost, unit cost, remarks, supplier/payee, account numbers, assignee/end-user, fund details.

Additional safeguards:

- The route accepts **only a strict UUID** (`isUUID`); anything else returns `404`, never a `500`.
- IDs are random UUIDv4 — **not enumerable**. There is no "list all assets" endpoint.
- Response is cached (`s-maxage=60`) because the payload is non-sensitive.
- If the ID matches nothing, the response is still just `404 { error: "Asset not found" }` — it does not reveal whether the ID exists in the asset table vs. the stock table.

This is the cleanest answer to *"Isn't a public API a hole?"*: it is a **read-only, field-allowlisted, non-enumerable** endpoint, and every sensitive field is excluded at the `select` clause — not filtered later in the UI.

---

## 6. Integrity: duplicate submits and partial failures

### Idempotency (`src/lib/idempotency.ts`)

Critical writes — stocking, issuance, document generation, signup — accept an **IdempotencyKey**.

How it works in plain terms:

1. First request "claims" the key by inserting a row with `status = 'processing'`.
2. It runs the work, then stores the result with `status = 'completed'`.
3. A second request with the same key **waits** and returns the stored result — the work runs exactly once.
4. If the first attempt crashes, the claim is released (or reclaimed after 120 seconds), so a retry is safe.

This is what stops a slow double-click from stocking 100 units twice or generating two PARs.

### High-water-mark stocking

`stock.ts` treats `stocked_qty` as a high-water mark: re-processing the same inspection cannot double-stock. Even if idempotency is bypassed, the quantity math is still safe.

### Append-only history

Issuance documents and issuance records are **immutable snapshots**. Editing a later record never rewrites history — the audit trail stays truthful.

---

## 7. Error handling and information leakage

| Situation | What the user sees | What they never see |
| --- | --- | --- |
| Database paused/unreachable | "Database temporarily unavailable. Please try again in a moment." | Host, tenant, project ID, Prisma stack |
| Duplicate request still running | "Duplicate request is still processing…" | Internal key values |
| Invalid UUID on public API | `404 Asset not found` | Whether the record exists elsewhere |
| Unauthorized action | `Forbidden: …` | Which role the caller actually has |
| Validated form failure | `{ error: "…" }` | Database internals |

Read-path failures for transient connectivity use `logDbFallback`, which logs a warning and returns an empty fallback rather than tripping an error overlay or leaking connection details.

---

## 8. Auditing and accountability

- Every state-changing operation writes an `AuditLog` row: `user_id`, `action`, `module`, `details` (JSON), `created_at`.
- Audit writes are **best-effort**: a logging failure must never roll back a legitimate business transaction.
- Indexed by user, module, action, and time — so "who changed this and when" is answerable fast.
- Combined with ownership columns (`created_by`, `received_by`, `inspector_id`, `assigned_to`), every record has a named human behind it.

**Why best-effort?** Because the alternative — failing a delivery because the audit insert timed out — would be worse for operations. The trade-off is documented rather than hidden.

---

## 9. Honest limitations (say these before the panel finds them)

Credibility comes from naming the gaps yourself.

| Limitation | Reality | Mitigation / next step |
| --- | --- | --- |
| **No MFA enforced** | Login is password + email OTP at signup only | Supabase supports TOTP; enabling it is a config + UI change, not a redesign |
| **Password floor is 6 characters** | Supabase's default minimum | Raise to 12 + a breached-password check |
| **No application-level rate limiter** | Relies on Supabase Auth throttling and platform edge controls | Add an Upstash Redis fixed-window limiter (Redis is already wired) |
| **Prisma bypasses RLS** | The direct database connection is privileged, so authorization lives in app code | Every write goes through a guard; alternatively enable RLS + a scoped DB role |
| **Role cache is 60s stale** | A demoted admin keeps their old role for up to a minute | Busted immediately on role/status writes; TTL is the backstop |
| **No field-level encryption** | Sensitive columns rely on database/storage encryption | Add column encryption for account numbers if required |
| **No WAF in-repo** | Edge protection is a deployment concern | Put Cloudflare/Vercel rules in front of the app |

Saying "we chose to fail closed" matters: an unknown role returns `403`, an unauthenticated API call returns `401`, and an empty scope returns **no rows**, never all rows.

---

## 10. Panel Q&A bank

**Q: What stops an employee from opening the admin URL directly?**
A: Middleware matches `/super-admin/*` and compares the role; a mismatch redirects to `/`. Even if middleware were bypassed, every admin page and action calls `requireSuperAdmin()`, which throws for any non-admin.

**Q: How do you stop personnel from editing another personnel's delivery?**
A: Two layers. Reads use `personnel-scope.ts` to filter `received_by = me`. Writes re-check ownership in the action — the UI hiding a button is never the control.

**Q: Where is authorization actually enforced?**
A: In the server action / route handler, at the first line, before any database call. Middleware is defense in depth, not the boundary.

**Q: Can someone sign up as Super Admin?**
A: They can request a role at signup, but the account is created `pending` and the session is revoked. A Super Admin must approve it. Role changes after that are admin-only and audited.

**Q: Is the QR public endpoint a data leak?**
A: No. It returns an explicit allowlist of identification fields, refuses non-UUID input, and cannot be enumerated. Costs, remarks, suppliers, account numbers, and assignees are never selected.

**Q: What happens if the database goes down?**
A: Reads degrade to empty fallbacks; writes return a generic retry message. No connection string, host, or tenant name is exposed.

**Q: How do you prevent duplicate stock entries?**
A: Idempotency keys make the operation run once per key, and `stocked_qty` is a high-water mark so re-processing the same inspection cannot double-count.

**Q: How do you prevent SQL injection?**
A: All access is through Prisma's parameterized API. The few raw queries use tagged templates with bound parameters; user input never becomes SQL text.

**Q: How do you prevent XSS?**
A: React auto-escaping everywhere, one static CSS-only `dangerouslySetInnerHTML`, and uploaded workbooks are parsed as data — never executed.

**Q: How is the audit trail protected?**
A: `AuditLog` rows are insert-only from the app; there is no update or delete path in the UI. They record actor, action, module, and details.

**Q: What if a user is deactivated while logged in?**
A: Within at most 60 seconds the next request re-reads the cached role and signs them out. Role/status writes also bust the cache immediately.

**Q: Do you store passwords?**
A: No. Supabase Auth hashes and stores credentials; the app only stores the profile (name, role, status, office, employee number).

**Q: How do you know a request is really from the logged-in user?**
A: The server verifies the Supabase JWT (`getClaims` or `getUser`) and derives the user ID from the verified token — never from a form field or header the client controls.

**Q: What about file uploads?**
A: Server-side checks reject empty files and files over 10 MB, cap workbook sheets (100) and columns, and treat every cell as untrusted text/data.

**Q: Could a slow double-submit create two PARs?**
A: No. Issuance generation uses an idempotency key, so the second submission receives the first result instead of creating a second document.

**Q: Is the Super Admin all-powerful?**
A: For master data and users, yes. For personnel records they did not log, they are read-only — they can inspect only their own deliveries. That separation is enforced per row in the action.

**Q: What is your biggest security weakness?**
A: Authorization is application-layer because Prisma uses a privileged connection that bypasses RLS. That is why every write has an explicit guard. The next hardening step is database RLS plus a scoped service role, and MFA for admin accounts.

---

## 11. Sixty-second demo script

1. Open `/super-admin/users` in an employee session → redirected to `/` (middleware).
2. Call an admin server action directly from the console → `Forbidden: Super Admin only` (action guard).
3. Scan a QR tag while signed out → identification fields appear, cost and assignee do not (public allowlist).
4. Double-click "generate PAR" → one document, second response says duplicate (idempotency).
5. Open the audit log → the actor, action, and time are recorded (accountability).

---

## 12. Where the evidence lives

| Concern | File |
| --- | --- |
| Route gating, public paths, role cache | `middleware.ts` |
| Server-side role guards | `src/lib/auth-guard.ts` |
| Ownership scope + cached profile | `src/lib/personnel-scope.ts` |
| API guard order (401 → 403 → 404) | `src/lib/api-guard.ts` |
| Signup, OTP, login, session revoke | `src/app/(auth)/auth.ts` |
| Public asset tag allowlist | `src/app/api/public/assets/[id]/route.ts` |
| Duplicate-write protection | `src/lib/idempotency.ts` |
| High-water-mark stocking | `src/lib/stock.ts` |
| Audit trail | `src/lib/audit.ts`, `prisma/schema.prisma` (`AuditLog`) |
| Safe DB error handling | `src/lib/db-errors.ts`, `src/lib/idempotency.ts` |
| Upload limits | `src/app/super-admin/master-data/actions.ts` |
| Workbook parser caps | `src/lib/ppmp/inspector.ts`, `src/lib/ppmp/parser.ts` |
| Settings clamping | `src/lib/ppmp/procurement/settings.ts` |
| Session cookie handling | `src/lib/supabase/server.ts` |

> Keep this table updated when a guard moves. If a panel member asks "show me", open the file — the claim should always be one click from the code.
