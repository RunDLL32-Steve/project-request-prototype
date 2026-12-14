# Soft delete Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans.

**Goal:** Soft delete/restore with read-only deleted rows, an Is Deleted? filter defaulting to No, and a red DELETED banner in the modal.

**Spec:** [docs/superpowers/specs/2026-11-17-soft-delete-design.md](../specs/2026-11-17-soft-delete-design.md)

## Global Constraints
Staged, not committed. Prettier (`npm run format` twice). Missing `isDeleted` == "No".

## Review Focus
- Edit/restore race on DynamoDB (condition on read `isDeleted`).
- Existing rows without the field still show under the default filter.
- Restore PATCH must be exactly `{ isDeleted: "No" }`; combined with other fields is rejected.
- Saved filter round trip of "show all"; Clear all returns to default.
- Email body never mentions Is Deleted?.

### Task 1: Server (schema, store, audit, API, mailer) — test first
- [ ] Tests: `isDeleted` field + default; `blankRow().isDeleted === "No"`; file store: edit of deleted row throws `RecordDeleted`, restore allowed, restore+other field rejected, delete/restore audit actions; ddb store: rejects deleted edit, restore ok, update transaction conditions on read `isDeleted`; API: 409 for edit of deleted, delete then restore flow; mailer excludes `isDeleted`.
- [ ] Implement; `npm test` green.

### Task 2: UI
- [ ] `admin.html`: default filter, default-aware match/count/Clear all/saved filters, row buttons, muted + disabled deleted rows, modal banner + Delete/Restore, `styles.css`; `audit-log.html` labels.
- [ ] Browser check on an isolated server: default hides deleted, delete/restore, banner, disabled inputs, filter Yes/both, Clear all, saved filter round trip.

### Task 3: Docs + format
- [ ] README (feature, audit actions, API 409, data model); `npm run format` x2; `npm test`; stage.
