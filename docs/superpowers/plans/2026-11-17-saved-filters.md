# Saved filters Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Per-user saved filters on the admin table: save, apply, delete.

**Architecture:** `savedFilters` array in the existing per-user prefs record; a validation module; two API routes; a popover UI that hydrates the filter panel from state.

**Tech Stack:** Node/Express, `node --test`, vanilla JS in `public/admin.html`.

**Spec:** [docs/superpowers/specs/2026-11-17-saved-filters-design.md](../specs/2026-11-17-saved-filters-design.md)

## Global Constraints
- Nothing is applied on page load; no sharing; no rename.
- Limits: name 1-60 chars, max 25 per user, `text` <=200, `in` <=50 items of <=200, `from`/`to` <=50, `search` <=200.
- Both stores (DynamoDB, file) work via existing `getPrefs`/`setPrefs`; no infra changes.
- Staged, not committed (user instruction).

## Review Focus
- Column-order save keeps `savedFilters`; saved-filter save/delete keeps `columnOrder`.
- Same name differing only by case overwrites, keeping the id.
- Unknown filter keys, wrong shapes, oversize input, 26th filter -> 400.
- Saved value no longer in a field's options still applies (matches nothing) without error.
- Applying a saved filter updates every control (text, ranges, chips) and clears stale ones.

---

### Task 1: Validation and API

**Files:** Create `src/saved-filters.js`, `test/saved-filters.test.js`, `test/prefs-api.test.js`; Modify `src/app.js:103-129`.

**Interfaces:**
- Produces: `validateSavedFilter(body: unknown): { value: { name: string, filters: object, search: string } } | { error: string }`; `MAX_SAVED = 25`.
- Produces routes: `POST /api/admin/saved-filters`, `DELETE /api/admin/saved-filters/:id`; `GET /api/admin/prefs` -> `{ columnOrder, savedFilters }`.

- [ ] **Step 1: Failing tests.** `test/saved-filters.test.js`: accepts `{name:" Mine ",filters:{status:{in:["New"]}},search:""}` and returns trimmed name; rejects empty/61-char name, unknown key `bogus`, `{status:{in:"New"}}`, `in` with 51 items, extra property `{status:{eq:"x"}}`, search of 201 chars. `test/prefs-api.test.js`: start `createApp` with `DEV_AUTH` config and an in-memory store on `app.listen(0)`, use `fetch`: POST saves and GET returns it; same name in different case overwrites with same id; PUT prefs `columnOrder` keeps `savedFilters`; POST keeps `columnOrder`; 26th distinct name -> 400; DELETE removes, second DELETE -> 404.
- [ ] **Step 2: Run** `npm test` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `validateSavedFilter` per Global Constraints, keys checked against `FIELD_BY_KEY`.
- [ ] **Step 4: Routes.** In `app.js`: GET prefs adds `savedFilters: p?.savedFilters || []`; PUT prefs becomes `setPrefs(id, { ...existing, columnOrder: order, email })`; POST/DELETE read existing prefs, change `savedFilters` (`id` via `crypto.randomUUID()`), write `{ ...existing, savedFilters, email }`, respond `{ savedFilters }`.
- [ ] **Step 5: Run** `npm test` — Expected: all PASS.
- [ ] **Step 6: Stage** `git add src test`.

### Task 2: UI

**Files:** Modify `public/admin.html`, `public/styles.css`.

**Interfaces:**
- Consumes: Task 1 routes; `filters`, `search`, `buildFilterPanel()`, `buildMultiSelect(f)` (add `set(values)` that ticks/paints without calling `setFilter`), `render()`.

- [ ] **Step 1: Hydration.** `buildFilterPanel()` initialises each control from `filters[key]` (text value, from/to, multiselect `set`).
- [ ] **Step 2: Popover.** "Saved filters" button + popover in the toolbar per the spec; load list from `GET /api/admin/prefs` at startup; apply = `filters = clone`, `search.value`, `page = 1`, `buildFilterPanel()`, `render()`, close popover; delete with `confirm` then `DELETE`; save with name input, overwrite `confirm`, `POST`; errors via existing `fail()`.
- [ ] **Step 3: Styles** for the popover (fixed/absolute, theme variables, closes on outside click/Escape).
- [ ] **Step 4: Verify in browser** (both themes unnecessary; desktop + narrow): save two views, switch between them, controls reflect state, reload keeps them but does not apply them, delete works, column drag keeps them, no console errors.
- [ ] **Step 5: Stage** `git add public`.
