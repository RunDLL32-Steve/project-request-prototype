# Soft delete — design

Status: approved by user 2026-11-17. Stage, do not commit.

## Intent
Admins soft-delete submissions from the admin grid (hidden, never erased) and can undo it. A deleted entry shows a red "DELETED" banner across the top of the modal, and cannot be edited until it is restored.

## Goals / non-goals / anti-goals
- Goals: delete + restore from grid row and from the modal; "Is Deleted?" filter defaulting to "No"; deleted rows read-only; delete/restore audited.
- Non-goals: hard delete, bulk delete, deleted-row retention policy, reusing Project IDs.
- Anti-goals: a deleted row editable by bypassing the UI or by racing another admin; existing rows disappearing because they lack the field; deleted flag leaking into the new-request email.

## Design
- Field `isDeleted`, label **Is Deleted?**, type select `No`/`Yes`, source admin, `defaultValue: "No"` (missing/blank is treated as "No", so existing rows are unaffected). New rows start `No`. Excluded from the email.
- Server rule (in the store, atomic): a deleted row accepts only a PATCH that is exactly `{ isDeleted: "No" }` (restore); anything else fails with `RecordDeleted` -> HTTP 409 "This request is deleted. Restore it before editing." In DynamoDB the transaction also conditions on the `isDeleted` value that was read, so a delete by another admin between read and write cancels the edit.
- Audit: a change of `isDeleted` is logged as `request.deleted` (No -> Yes) or `request.restored` (Yes -> No), not as a generic edit.
- Grid: new rows' first cell gets a delete button (restore button on deleted rows); deleted rows are muted and every input in them is disabled; the Is Deleted? input is always display-only (the buttons own it). Delete asks for confirmation; restore does not.
- Modal: a red full-width "DELETED" banner above the header when the request is deleted; all fields disabled; a Delete/Restore button in the header.
- Filter: "Is Deleted?" multi-select starts as `No` on page load. "Filters (n)" and Clear all treat that default as "no filter": Clear all resets to the default. Applying a saved filter that lacks the field gets the default `No`; saving while the field is cleared (show all) stores both values explicitly so "show all" round-trips.
- Audit page labels: "Record deleted" / "Record restored".
- Files: `src/schema.js`, `src/store.js`, `src/audit.js`, `src/app.js`, `src/mailer.js`, `public/admin.html`, `public/audit-log.html`, `public/styles.css`, README, tests.
