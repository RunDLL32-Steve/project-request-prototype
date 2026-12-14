# Saved filters per user — design

Status: approved by user 2026-11-17 (quick switching between views; nothing applied on page load).

## Intent
An admin saves the current filter set under a name, re-applies it later with one click, and deletes it. Purpose: quick switching between views.

## Goals / non-goals / anti-goals
- Goals: save, apply, delete; per signed-in user; works on both stores (DynamoDB prefs table, local file).
- Non-goals: sharing between users, a default filter loaded on page open, rename (saving an existing name overwrites it after confirm).
- Anti-goal: saving filters must never clobber the column order, and a column-order save must never clobber saved filters. Today `PUT /api/admin/prefs` replaces the whole prefs record with only `columnOrder`, so it must become a merge.

## Approaches
1. **Saved filters inside the existing per-user prefs record** (chosen): `savedFilters: [{ id, name, filters, search }]`; no new table or infra (the DynamoDB prefs table is already provisioned).
2. A separate DynamoDB table / file — needs template.yaml and IAM changes for no benefit at 25 items per user.

## Design (my calls)
- Data: `filters` is the page's filter object (`{ text }` | `{ in: [...] }` | `{ from, to }` per field key); `search` is the quick-search box text.
- API (admin-only, like prefs): `GET /api/admin/prefs` also returns `savedFilters`; `POST /api/admin/saved-filters` (body `{ name, filters, search }`, same name case-insensitive overwrites and keeps its id; returns the list); `DELETE /api/admin/saved-filters/:id` (returns the list; unknown id = 404).
- Validation (new `src/saved-filters.js`): name trimmed 1-60 chars; max 25 per user; every filter key a real field; each value has only `text` (string <=200), `in` (array <=50 of strings <=200), `from`/`to` (string <=50); `search` string <=200. Rejects with 400.
- UI: "Saved filters" button next to Filters opens a popover: a list of saved names (click applies: replaces current filters and search, rebuilds panel controls from state, page 1), a delete button per entry with confirm, and a name input + Save button at the bottom (disabled when no filter/search is active; confirm before overwrite). Nothing is applied on load.
- Tests: `node --test` for validation and for the API (merge safety, upsert, cap, delete, 404).
- Files: `src/saved-filters.js` (new), `src/app.js`, `public/admin.html`, `public/styles.css`, `test/*.test.js` (new).
