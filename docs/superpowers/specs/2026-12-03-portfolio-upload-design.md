# Portfolio upload from the admin page — design

## Intent
Today the project data is refreshed from the "STS IT Project Portfolio" workbook by a developer running
`scripts/xlsx-to-json.py` + `scripts/seed-projects.mjs` against each AWS account. Users who hold **both** the
Entra app roles `Admin` and `Uploader` should be able to do this themselves from the admin page.

## Goals
- An **Upload portfolio** control on the admin page, visible only to users with `Admin` **and** `Uploader`.
- The server enforces the same rule on every upload endpoint (hiding the button is not the security).
- Two steps: upload → validation report and counts → explicit **Confirm** → write.
- Same mapping/validation as the CLI today, shared in one module (no second copy of the rules).
- Every refresh is audit-logged (who, file name, counts) and the uploader gets a JSON backup of what was overwritten.

## Non-goals / anti-goals
- No merge logic and no per-field diff preview. No undo button (the downloaded backup is the recovery path).
- Never delete rows that are not in the file; never touch app-created rows (IDs not in the file).
- Never write anything on a file with validation problems.
- Does not change the audit-log, user-prefs or saved-filter tables.

## Behaviour decided with the user
- **Full replace by Project ID.** Every project in the file overwrites the stored row with the same ID, including
  admin edits and soft-delete flags on those rows. Rows with IDs not in the file (e.g. 92+) are left alone.
- Project ID counter only ever moves **up** to the highest ID in the file (as the CLI does).
- Roles: new Entra app role `Uploader`, name configurable via `ENTRA_UPLOADER_ROLE` (default `Uploader`).
  `/api/me` gains `canUpload` (= Admin && Uploader); the page shows the button only when true.
- A bare `-` in a number/money/date cell is treated as empty with **no** import note (all other unparseable
  text keeps today's behaviour: blank the field, keep the original text in Key Risks / Issues).

## Approaches considered
- **A. Server-side parse (chosen).** Browser posts the `.xlsx`; the server parses (new dependency, e.g. `exceljs`),
  validates with the shared mapping, writes in batches. One source of truth for validation; bigger Lambda bundle.
- B. Browser-side parse (SheetJS) posting JSON. Smaller Lambda but ships a large library to every admin and the
  server must re-validate client-built data anyway.
- C. S3 upload + background job. Handles huge files; new bucket/permissions/runner is overkill for ~100 rows.

## Design
- **Shared module** `src/portfolio-import.js`: column map, value map, row mapping, validation report. The seed
  script is changed to import it (CLI keeps working and still accepts the Python-produced JSON). New xlsx reader
  reads sheet `Project Summary`, header row 3, dates as `YYYY-MM-DD` (same as `xlsx-to-json.py`).
- **Endpoints** (all behind `authenticate` + a new `requireUploader` = Admin && Uploader, 403 otherwise):
  - `POST /api/admin/import/preview` — raw xlsx body (size-capped). Returns `{ ok, projectCount, idRange, newIds,
    overwriteIds, cleaned[], problems[] }`. Writes nothing.
  - `POST /api/admin/import/apply` — the browser re-posts the same file (server is stateless on Lambda); the server
    re-parses and re-validates, refuses on any problem, snapshots the rows it will overwrite, writes, moves the
    counter, writes one audit entry, and returns `{ written, snapshot }`. The browser downloads `snapshot` as JSON.
- **Store**: new `store.importRows(rows, actor, meta)` on both the DynamoDB and local-file stores. DynamoDB writes
  in batches (not one transaction — over the 100-item limit); the audit entry is written last. A partial failure is
  reported and safe to re-run (writes are idempotent).
- **Audit**: new action `portfolioImported` with details `{ fileName, projectCount, newCount, overwrittenCount }`.
- **UI** (`public/admin.html` + `common.js`): "Upload portfolio" button → file picker (`.xlsx`) → modal showing the
  report and counts → Confirm / Cancel. Errors listed; Confirm disabled when there are problems.
- **Infra**: add the role to config; make sure the Lambda/API Gateway path accepts a binary body (serverless-http
  binary handling). Entra: create the `Uploader` app role and assign it (manual, per environment).

## Constraints
- API Gateway HTTP API 10 MB payload limit and a 6 MB synchronous Lambda payload limit (the file travels as base64 in a JSON body, +33%); Lambda 30 s timeout; cap upload at ~3 MB.
- Entra changes are made by the user in the portal; nothing in this repo creates the role.

## Left to the builder (my calls, flag if wrong)
- Library choice (`exceljs` vs `read-excel-file`) and exact size cap.
- Whether to confirm DynamoDB point-in-time recovery is on for the prod table as a second safety net.
- Tests with `node --test`: role gating (Admin only → 403, both → ok), preview writes nothing, apply replaces by ID
  and leaves IDs outside the file alone, counter only goes up, problems block apply, `-` handling, audit entry written.
