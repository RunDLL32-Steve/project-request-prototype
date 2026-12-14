# Portfolio Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Users holding both Entra app roles `Admin` and `Uploader` can upload the IT Project Portfolio `.xlsx` from the admin page, review a validation report, and confirm a full replace-by-Project-ID refresh of the requests table.

**Architecture:** The workbook mapping/validation moves out of `scripts/seed-projects.mjs` into a shared module used by both the CLI and two new endpoints (`preview`, `apply`). The browser sends the file as base64 inside a JSON body (no binary-body handling in API Gateway). A new `store.importRows` (DynamoDB + file store) overwrites rows by ID, raises the ID counter, and writes one audit entry.

**Tech Stack:** Node 18+ ESM, Express 4, `node --test`, DynamoDB (`@aws-sdk/lib-dynamodb`), new dependency `read-excel-file` (`readSheet` from `read-excel-file/node`, takes a Buffer + sheet name), vanilla-JS admin page.

**Spec:** `docs/superpowers/specs/2026-12-03-portfolio-upload-design.md`

**Commits:** none of these tasks commit; commit only when the user asks.

## Global Constraints

- Role name configurable: `ENTRA_UPLOADER_ROLE`, default `Uploader`. Upload allowed only when the token holds `Admin` **and** `Uploader` (`config.adminRole` + `config.uploaderRole`).
- Server enforces on every import endpoint (403 otherwise); the button is hidden unless `/api/me` returns `canUpload: true`.
- Workbook: sheet `Project Summary`, header row 3, data from row 4, rows without a Project ID skipped, dates as `YYYY-MM-DD` (identical to `scripts/xlsx-to-json.py`).
- Full replace by Project ID; IDs not in the file (e.g. 92+) are never touched or deleted; counter only moves up to the file's max ID.
- A bare `-` in a number/money/date cell is empty with **no** import note; other unparseable text keeps today's behaviour (blank the field, keep original text in `keyRisksIssues` as `Import note: "<col>" in the source spreadsheet was "<val>".`).
- Never write when there are validation problems or zero rows.
- Upload cap: 3 MB decoded file; JSON body limit for the import routes 5 MB (a synchronous Lambda payload is capped at 6 MB; base64 adds 33%).
- Audit action `portfolio.imported`, details `{ fileName, projectCount, newCount, overwrittenCount }`.
- Code style: 4-space indent, double quotes, Prettier (`npm run format`).

## Review Focus

1. **Empty or header-only workbook** → must be rejected ("no projects found"), not applied (the seed script's `Math.max()` of nothing is `-Infinity` and would corrupt the counter). Test in Task 2 and Task 4.
2. **Not an xlsx / corrupt / missing `Project Summary` sheet** → 400 with a readable message, nothing written. Test in Task 2 and Task 4.
3. **Date cells** arrive from the library as `Date` objects → must come out as the same `YYYY-MM-DD` the Python script produced, with no timezone off-by-one. Test in Task 2.
4. **Soft-deleted or admin-edited row whose ID is in the file** → overwritten by the file's values (`isDeleted` back to its default); rows outside the file untouched. Test in Task 3.
5. **Double-click / repeated Confirm** → second apply is harmless (idempotent writes) and the UI disables Confirm while a request is in flight. Test in Task 3 (idempotent) and Task 5 (manual).
6. **Uploader without Admin, and Admin without Uploader** → 403 on both endpoints. Test in Task 1 and Task 4.

---

### Task 1: Uploader role (config, auth, `/api/me`)

**Files:**
- Modify: `src/config.js`, `src/auth.js`, `src/app.js` (only `/api/me` stays as-is: it already returns `req.user`), `.env.example`
- Test: `test/uploader-role.test.js`

**Interfaces:**
- Produces:
  - `config.uploaderRole: string` (env `ENTRA_UPLOADER_ROLE`, default `"Uploader"`), `config.devUploader: boolean` (env `DEV_UPLOADER`, default true, only meaningful with devAuth).
  - `export function userFlags(roles: string[], config): { isAdmin: boolean, canUpload: boolean }` in `src/auth.js` — `canUpload = isAdmin && roles.includes(config.uploaderRole)`.
  - `req.user` gains `canUpload: boolean`; `createAuth(config)` also returns `requireUploader(req, res, next)` → 403 `{ error: "Uploader access required" }` unless `req.user?.canUpload`.

- [ ] **Step 1: Write the failing tests** in `test/uploader-role.test.js`
  - `userFlags(["Admin","Uploader"], cfg)` → `{ isAdmin: true, canUpload: true }`
  - `userFlags(["Uploader"], cfg)` → `{ isAdmin: false, canUpload: false }`
  - `userFlags(["Admin"], cfg)` → `{ isAdmin: true, canUpload: false }`
  - `userFlags([], cfg)` and `userFlags(undefined, cfg)` → both false
  - `requireUploader` with fake `req.user = { isAdmin: true, canUpload: false }` → `res.status(403)` called, `next` not called; with `canUpload: true` → `next` called.
  - Dev auth: via `createApp` + file store (copy the harness from `test/soft-delete-api.test.js`) with `devAuth: true, devUploader: true` → `GET /api/me` returns `canUpload: true`; with `devUploader: false` → `false`.
- [ ] **Step 2:** Run `node --test test/uploader-role.test.js` → FAIL (`userFlags` not exported).
- [ ] **Step 3:** Implement the config fields, `userFlags`, wire it into `authenticate` (both dev and token paths; dev: `canUpload = isAdmin && config.devUploader`), add `requireUploader`, export it. Add `ENTRA_UPLOADER_ROLE=Uploader` and `DEV_UPLOADER=true` to `.env.example` with a one-line comment each. The existing `isAdmin` closure in `createAuth` can be replaced by `userFlags`.
- [ ] **Step 4:** Run `node --test` (whole suite) → all PASS.

---

### Task 2: Shared workbook mapping + xlsx reader

**Files:**
- Create: `src/portfolio-import.js` (pure mapping/validation), `src/portfolio-xlsx.js` (workbook → records), `scripts/make-portfolio-fixture.py` (one-off, builds the fixture), `test/fixtures/portfolio-sample.xlsx`
- Modify: `scripts/seed-projects.mjs` (use the shared mapping), `package.json` (+ `read-excel-file`)
- Test: `test/portfolio-import.test.js`

**Interfaces:**
- Produces:
  - `src/portfolio-import.js`: `export function mapPortfolioRecords(records: object[]): { rows: object[], problems: string[], cleaned: string[], unknownColumns: string[] }`. `records` are the header-keyed objects `xlsx-to-json.py` produces (`"Project ID": "IT-0010"`, dates already `YYYY-MM-DD`). Moves `COLUMNS`, `VALUE_MAP` and the per-record loop verbatim from the seed script, plus: bare `"-"` for number/money/date fields → field left blank, **no** `cleaned` entry and no import note; zero `records`/zero mapped rows → a problem `"No projects found in the workbook"`; duplicate Project IDs → problem (existing behaviour).
  - `src/portfolio-xlsx.js`: `export async function readPortfolioWorkbook(buffer: Buffer): Promise<object[]>` — `readSheet(buffer, "Project Summary")` from `read-excel-file/node`, header = row 3 (index 2), data from row 4; skip null/blank header columns and null/blank-string cells; trim strings; `Date` cells → `YYYY-MM-DD` via UTC parts (`toISOString().slice(0,10)`); skip rows with no Project ID. Throws `Error` named `WorkbookError` with a readable message for: not an xlsx (`InvalidInputError`), missing sheet (`SheetNotFoundError` → `The workbook has no "Project Summary" sheet`).
- Consumes: `FIELD_BY_KEY`, `coerce` (`src/schema.js`), `blankRow` (`src/store.js`).

- [ ] **Step 1:** `npm install read-excel-file`. Confirm `node -e "import('read-excel-file/node').then(m=>console.log(typeof m.readSheet))"` prints `function`.
- [ ] **Step 2:** Write `scripts/make-portfolio-fixture.py` (openpyxl, three title/blank rows then header at row 3) producing `test/fixtures/portfolio-sample.xlsx` with sheet `Project Summary` and 4 projects: IT-0001 normal (with a real Excel date in Start Date), IT-0002 with `Est Hours Remaining (Internal)` = `Needs Scoped`, IT-0003 with `Total Cost Incurred to Date ($)` = `-`, and a fourth row with no Project ID (must be skipped). Run it with `python -I scripts/make-portfolio-fixture.py test/fixtures/portfolio-sample.xlsx`.
- [ ] **Step 3: Write the failing tests** in `test/portfolio-import.test.js`
  - `readPortfolioWorkbook(fixture)` returns 3 records; record 1's `Start Date` equals the exact `YYYY-MM-DD` you wrote into the fixture (pins the no-timezone-shift requirement).
  - `readPortfolioWorkbook(Buffer.from("not a workbook"))` rejects with `name === "WorkbookError"`.
  - `readPortfolioWorkbook` of a workbook lacking the sheet rejects with the `no "Project Summary" sheet` message (build it in the test with a second tiny fixture generated by the same Python script or `test/fixtures/no-sheet.xlsx`).
  - `mapPortfolioRecords`: projectIds `[1,2,3]`, `legacyId` `"IT-0001"`; IT-0002 → `estHoursRemainingInternal` is `null`, `keyRisksIssues` contains `Import note: "Est Hours Remaining (Internal)" in the source spreadsheet was "Needs Scoped".`, `cleaned.length === 1`; IT-0003 → `totalCostToDate` is `null`, **no** note in `keyRisksIssues`, not in `cleaned`.
  - `mapPortfolioRecords([])` → `problems` contains `No projects found in the workbook`.
  - `mapPortfolioRecords` with two records both `IT-0001` → a duplicate-ID problem; with `"Project ID": "X1"` → `Project ID is not IT-nnn` problem.
  - Every row from the fixture has `submittedAt === null` and `status` set (`"New"` when blank) — same as the seed script.
- [ ] **Step 4:** Run `node --test test/portfolio-import.test.js` → FAIL (modules missing).
- [ ] **Step 5:** Implement both modules as specified; then replace the inline mapping in `scripts/seed-projects.mjs` with `mapPortfolioRecords(raw)` (keep its report printing, `--apply/--replace/--table/--backup-dir` behaviour and exit codes; keep the `Math.min/max` summary line guarded for an empty set).
- [ ] **Step 6:** Run `node --test` → PASS. Then golden check against the real workbook: `python -I scripts/xlsx-to-json.py <the Downloads xlsx copy> <scratch>/golden.json`, and in a scratch Node one-liner compare `mapPortfolioRecords(JSON.parse(golden))` with `mapPortfolioRecords(await readPortfolioWorkbook(buffer))` using `assert.deepEqual` on `rows` (expect equal, 91 rows; the only allowed difference is the removed `-` notes — if rows differ elsewhere, fix the reader). Run `node scripts/seed-projects.mjs <golden.json>` (dry run) and confirm "No validation problems".

---

### Task 3: `store.importRows` + audit action

**Files:**
- Modify: `src/audit.js` (add `AUDIT_ACTIONS.portfolioImported = "portfolio.imported"`), `src/store.js` (both stores)
- Test: `test/import-rows-file-store.test.js`, `test/import-rows-ddb-store.test.js`

**Interfaces:**
- Produces on both stores: `importRows(rows: object[], actor: {name,email}, meta: { fileName: string }): Promise<{ written: number, newIds: number[], overwrittenIds: number[], snapshot: object[] }>`
  - `snapshot` = the stored rows whose IDs are in `rows`, read immediately before writing (deleted rows included).
  - Each row replaces the stored row with the same `projectId` entirely (no conditional put). Rows with other IDs are untouched.
  - Counter (`projectId` 0 item / file `lastId`) raised to `max(current, max row id)`, never lowered.
  - Exactly one audit entry `buildAuditEntry(actor, AUDIT_ACTIONS.portfolioImported, { details: { fileName, projectCount, newCount, overwrittenCount } })`, written **after** all rows.
  - DynamoDB: `BatchWriteCommand` in chunks of 25 `PutRequest`s, re-sending `UnprocessedItems` (up to 5 attempts with short backoff, then throw); counter via `UpdateCommand` with `ConditionExpression: "attribute_not_exists(lastId) OR lastId < :v"` (a `ConditionalCheckFailedException` is ignored); audit via `PutCommand` into `auditTable` with `auditPartition: AUDIT_PARTITION`. Existing IDs found with the same `list()` scan used elsewhere.
- Consumes: `AUDIT_PARTITION`, `buildAuditEntry` (`src/audit.js`).

- [ ] **Step 1: Write the failing tests**
  - File store (temp dir, as in `test/file-store-audit.test.js`): seed rows 1–3 and 92 via `create`/direct file write, soft-delete row 2 (`update(2,{isDeleted:"Yes"})`), then `importRows` rows 1,2,4 → `newIds [4]`, `overwrittenIds [1,2]`, `snapshot` has the old rows 1 and 2 (row 2 with `isDeleted "Yes"`), stored row 2 now has `isDeleted` back at its default (`"No"`/blank-default per `blankRow()`), rows 3 and 92 byte-identical, `lastId` is `max(previous, 4)`; one new audit entry with the exact details and `action "portfolio.imported"`.
  - Counter never lowered: importing rows with max ID 2 when `lastId` is 92 leaves it 92.
  - Idempotent: calling `importRows` twice with the same rows gives the same stored rows, second result has `newIds []`.
  - DDB store with `fakeDoc` (as `test/ddb-store-audit.test.js`): 60 rows → 3 `BatchWriteCommand`s (25/25/10) in order; an `UnprocessedItems` answer on the first call causes a resend of exactly those items; counter `UpdateCommand` uses the conditional expression above; the audit `PutCommand` is the **last** command sent; a persistently unprocessed batch throws and sends **no** audit put.
- [ ] **Step 2:** Run `node --test test/import-rows-file-store.test.js test/import-rows-ddb-store.test.js` → FAIL.
- [ ] **Step 3:** Implement `importRows` in both stores (file store inside the existing `locked(...)` wrapper, writing requests then `appendAudit`). Add the audit action constant.
- [ ] **Step 4:** Run `node --test` → PASS.

---

### Task 4: Import endpoints

**Files:**
- Modify: `src/app.js`
- Test: `test/import-api.test.js`

**Interfaces:**
- Consumes: `requireUploader` (Task 1), `readPortfolioWorkbook` + `mapPortfolioRecords` (Task 2), `store.importRows` + `store.list` (Task 3).
- Produces (both routes: `auth.requireAdmin` then `auth.requireUploader`; body `{ fileName: string, contentBase64: string }`):
  - `POST /api/admin/import/preview` → `200 { ok: boolean, fileName, projectCount, minId, maxId, newIds: number[], overwriteIds: number[], cleaned: string[], problems: string[] }`; `ok === (problems.length === 0)`. Writes nothing.
  - `POST /api/admin/import/apply` → `200 { written, newCount, overwrittenCount, snapshot }` on success; `400 { error, problems }` if validation problems; never writes then.
  - Common errors → `400 { error }`: missing/non-string fields, empty file, decoded size > 5 MB (`MAX_IMPORT_BYTES = 5 * 1024 * 1024`), `WorkbookError` message passed through.
  - The import routes get `express.json({ limit: "8mb" })` mounted on `/api/admin/import` **before** the global `express.json({ limit: "100kb" })`, so the global parser doesn't reject them.

- [ ] **Step 1: Write the failing tests** (file store + `devAuth` harness; `devUploader` true/false; fixture from Task 2 base64-encoded)
  - Admin without uploader (`devUploader:false`) → both endpoints 403 `Uploader access required`. A non-admin dev user (`adminRole` mismatch) → 403 `Admin access required`.
  - Preview of the fixture → `ok:true`, `projectCount 3`, `newIds [1,2,3]` on an empty store, `overwriteIds [1,2,3]` after applying; **store unchanged** after preview (`list()` length same, no audit entries).
  - Apply of the fixture → `written 3`, rows present, one `portfolio.imported` audit entry whose `actorEmail` is the dev user; `snapshot` is `[]` on the first run and the previous rows on a re-apply.
  - Garbage base64 / non-xlsx bytes → 400 with the `WorkbookError` text, nothing written; workbook with zero projects → 400/`ok:false` with `No projects found in the workbook`; oversize payload (> 5 MB decoded) → 400; missing `fileName` → 400.
  - Apply with a workbook containing a validation problem (build a fixture row with an invalid category) → 400 with `problems`, nothing written.
- [ ] **Step 2:** Run `node --test test/import-api.test.js` → FAIL (404s).
- [ ] **Step 3:** Implement both routes in `src/app.js`. Factor the shared "decode → size check → read workbook → map → classify new/overwrite IDs" into one local helper used by both handlers. `apply` calls `store.importRows(rows, actorOf(req), { fileName })`; add `/api/me`-style nothing else.
- [ ] **Step 4:** Run `node --test` → PASS.

---

### Task 5: Admin page UI, audit-log rendering, docs

**Files:**
- Modify: `public/admin.html` (button + modal + script), `public/styles.css` (modal/report styles, reuse existing classes where possible), `public/audit-log.html` (render `portfolio.imported`), `README.md`

**Interfaces:**
- Consumes: `GET /api/me` → `canUpload`; the two endpoints from Task 4 via `api()` from `public/common.js` (JSON body, so no change to `common.js`).
- Produces: nothing code-level.

- [ ] **Step 1:** In `public/admin.html` add an `Upload portfolio` button (`id="uploadBtn"`, class `btn-secondary`, `hidden` in the markup) in the toolbar, a hidden `<input type="file" accept=".xlsx">`, and a modal (`role="dialog"`, `aria-modal`, reuse the overlay pattern) with: file name, report area, **Confirm refresh** and **Cancel**. After `const me = await api("/api/me")` (line ~1234) set `uploadBtn.hidden = !me.canUpload`.
- [ ] **Step 2:** Behaviour: choose file → read as base64 (`FileReader.readAsDataURL`, strip the prefix) → `POST /api/admin/import/preview` → render "N projects (IDs a–b): X new, Y will be overwritten, Z cells cleaned" plus the `cleaned` and `problems` lists (escape text via `textContent`); Confirm disabled when `ok` is false and **disabled again while the apply request is in flight**; Confirm → `POST /api/admin/import/apply` with the same file → download `snapshot` as `portfolio-backup-<UTC timestamp>.json` via `Blob` + temporary `<a download>` (skip when empty), show "Refreshed N projects", then reload the grid with the existing load function. Errors shown in the modal; Escape/Cancel close it.
- [ ] **Step 3:** `public/audit-log.html`: read how entries are rendered and make `portfolio.imported` entries readable (action label plus `fileName` and counts from `details`); no change to other actions.
- [ ] **Step 4:** `README.md`: document the `Uploader` Entra app role (create it alongside `Admin`/`Default`, assign to chosen admins, redeploy not required for the role itself), `ENTRA_UPLOADER_ROLE`, `DEV_UPLOADER`, the two-step upload flow, the 5 MB cap, and that a refresh overwrites admin edits for IDs in the file and does not delete other rows.
- [ ] **Step 5 (manual verification, run skill):** start the app locally (`npm run dev`, `DEV_AUTH=true`): (a) with `DEV_UPLOADER=true` the button shows; upload the real workbook, check the report (91 projects, no problems), Confirm, backup downloads, grid shows 91 rows, audit log shows the entry; click Confirm twice quickly → second click ignored. (b) restart with `DEV_UPLOADER=false` → no button, and `curl -X POST localhost:3000/api/admin/import/preview` returns 403. (c) upload a text file renamed `.xlsx` → readable error, nothing changes.
- [ ] **Step 6:** Run `npm run format:check` and `node --test` → clean/PASS. (Deploying to dev/prod is a separate step the user triggers: `sam build && sam deploy` for nonprod, `sam deploy --config-env prod` for prod.)
