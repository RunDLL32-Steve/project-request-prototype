# Audit Log — design

Status: approved by user 2026-11-17 (atomic change + audit entry; stage, do not commit).

## Intent
An admin-section "Audit Log" page lists every save, delete and record-modification event, who did it, and when. Timestamps are stored in UTC and shown in the viewer's local time.

## Goals / non-goals / anti-goals
- Goals: log request submissions, per-field record edits (old -> new), saved-filter saves/deletes; newest first, paged; admin-only; append-only.
- Non-goals: backfilling history (none exists), logging column-order drags, search/filter/export on the page, editing or deleting entries.
- Anti-goals: an edit saved without its audit entry, or an audit entry for an edit that did not happen; a new Entra redirect URI to register.

## Approaches (failure handling investigated and chosen by user)
1. **Atomic `TransactWriteItems` of change + audit entry** (chosen): all-or-nothing, so a failed audit write fails the save cleanly and a retry is safe. Cost ~2x write capacity (negligible). A transaction returns no old values, so an edit reads the row first and commits with a condition that each changed field still holds the value read; on conflict re-read and retry (max 3), then HTTP 409.
2. Fail-open (best-effort audit) — silent gaps. Rejected.
3. Save-then-audit, fail-closed — change persists while user sees an error. Rejected.
4. DynamoDB Streams + Lambda — no actor in stream records, 24h retention, more infra. Rejected.

## Design (my calls unless noted)
- Entry: `{ id, at (UTC ISO), actorName, actorEmail, action, projectId?, field?, oldValue?, newValue?, details? }`; actions `request.created`, `request.updated` (one entry per field that actually changed; no-op saves write nothing), `savedFilter.saved`, `savedFilter.deleted`.
- Storage: new DynamoDB table `AuditLogTable`, partition key `auditPartition` (constant "AUDIT"), sort key `sortKey` = `at#id`, so a descending Query gives newest first. Lambda gets a narrow policy (PutItem + Query only) so entries cannot be changed or deleted. Locally: `data/audit.json`, written under the existing write lock.
- Create: counter increment (as today, may leave a gap on failure), then transaction of row Put + audit Put.
- Saved filters: prefs Put + audit Put in one transaction. Column order: no audit.
- API: `GET /api/admin/audit-log?limit=&cursor=` (admin-only; default 50, max 200) -> `{ entries, nextCursor }`; bad cursor -> 400.
- Page `public/audit-log.html` at `/audit-log`: table (When, User, Action, Project, Details), local time via `toLocaleString` with the UTC value as tooltip and `<time datetime>`, "Load more". Header link "Audit Log" on the admin page.
- Sign-in on the new page redirects back to `/admin` (already a registered Entra redirect URI), so no Entra change.
- Config: `AUDIT_TABLE` required when `DDB_TABLE` is set. README updated.
