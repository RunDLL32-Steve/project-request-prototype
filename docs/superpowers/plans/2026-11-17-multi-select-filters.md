# Multi-select filters Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The six dropdown filters on the admin table accept multiple values, behaving like Key Lime's Work Order Status multi-select.

**Architecture:** Replace the `<select>` in `buildFilterPanel()` with a small hand-built multi-select widget (chips box + checkbox list with search). Filter state changes from `{ eq }` to `{ in: [...] }`, matched in `matches()`. No new dependencies; static page, no build step.

**Tech Stack:** Vanilla JS inline in `public/admin.html`, CSS in `public/styles.css`.

**Spec:** [docs/superpowers/specs/2026-11-17-multi-select-filters-design.md](../specs/2026-11-17-multi-select-filters-design.md)

## Global Constraints

- Only fields with `type: "select"` change (Project Category, Priority, Status, Business Segment, W/N, Risk to Est. Completion Date); text, date and number-range filters are untouched.
- No third-party library; no build step.
- Empty selection = no filter; multiple picks are OR'd; one pick behaves as the old dropdown did.
- Keep: "Filters (n)" count, `page = 1` on change, Clear all.
- Keyboard accessible: real checkboxes, `aria-expanded` on the toggle, Escape closes.

## Review Focus

- Clear all must reset every widget (chips gone, boxes unticked), not just `input`/`select`.
- Option text containing `&`, `<` or quotes must render as text (use `textContent`, never `innerHTML`).
- Rows whose value is empty/null match only when no filter is set on that field.
- Opening one widget closes any other open one; outside click closes it.
- Search text in the list resets after each pick, and an empty search result shows "No matches".

---

### Task 1: Multi-select filter logic and widget

**Files:**
- Modify: [public/admin.html](../../../public/admin.html) — `setFilter` (~L126), `matches` (~L134), `buildFilterPanel` (~L152, the `f.type === "select"` branch), `clearAll` (~L191)

**Interfaces:**
- Produces: `filters[key] = { in: string[] }` for select fields; `function buildMultiSelect(f): { el: HTMLElement, reset(): void }` (kept in the same inline script); `const resetters = []` array of `reset` callbacks that `clearAll()` calls.

- [ ] **Step 1: Matching.** In `matches()`, replace the `fv.eq` branch with `fv.in`: `if (!fv.in.includes(String(v ?? ""))) return false;`. In `setFilter`, ensure an empty `in` array removes the filter (the existing empty-value cleanup only handles `""`/`undefined`, so add `if (Array.isArray(next.in) && !next.in.length) delete next.in;`).
- [ ] **Step 2: Widget.** Implement `buildMultiSelect(f)`: a wrapper `div.msel` containing a toggle `button.msel-box` (`aria-expanded`, `aria-haspopup="listbox"`) that shows chips (`span.msel-chip` with a remove `×` button) or the text "Any", and a popup `div.msel-pop[hidden]` with a search `input` plus one `label > input[type=checkbox] + span` per `f.options` (set text via `textContent`). Search hides non-matching options and shows "No matches" when none remain. Each tick calls `setFilter(f.key, { in: selectedArray })`, clears the search text, and keeps the popup open. Returns `{ el, reset }` where `reset()` unticks all, clears search and chips.
- [ ] **Step 3: Open/close.** Toggle opens/closes its popup; opening closes any other open `.msel-pop`; a document `click` outside `.msel` and the Escape key close it (Escape returns focus to the toggle).
- [ ] **Step 4: Wire in.** In `buildFilterPanel`, the `select` branch appends `buildMultiSelect(f).el` and pushes its `reset` onto `resetters` (empty `resetters` at the start of `buildFilterPanel`). In `clearAll`, call every `resetters` entry and keep the existing `input` reset.
- [ ] **Step 5: Verify.** Run `npm start`, open the admin page, tick two Status values and confirm rows from both appear; tick one and confirm single-value behavior; untick all and confirm all rows return. Expected: counts in "Showing x–y of z" match. Also check browser console has no errors (chrome-devtools `list_console_messages`).
- [ ] **Step 6: Commit** (only when the user asks): `git add public/admin.html && git commit -m "Add multi-select filtering for select fields"`

### Task 2: Widget styling and end-to-end check

**Files:**
- Modify: [public/styles.css](../../../public/styles.css) — after the `.fgrid`/`.ffield` rules (~L106-110)

**Interfaces:**
- Consumes: class names from Task 1: `.msel`, `.msel-box`, `.msel-chip`, `.msel-pop`.

- [ ] **Step 1: Style.** `.msel { position: relative }`; `.msel-box` matches input look (border, padding 6px 8px, 13px font, full width, wraps chips, `max-height` ~5rem with `overflow-y: auto` as Key Lime does); `.msel-chip` small pill with `×`; `.msel-pop` absolutely positioned under the box, `z-index` above the panel, `max-height: 220px; overflow: auto`, card background and border from existing CSS variables (`--card`, `--line`). The `.filter-panel` has `overflow: auto`, so confirm the popup is not clipped; if it is, switch `.msel-pop` to `position: fixed` placed from the toggle's bounding rect on open.
- [ ] **Step 2: Verify visually.** With the page open at desktop and narrow (~400px) widths, screenshot (chrome-devtools `take_screenshot`) the open filter panel with a widget open and with three chips. Expected: popup fully visible, chips wrap/scroll, no horizontal page scroll.
- [ ] **Step 3: Regression pass.** Check each Review Focus item above in the browser, plus that text and range filters, "Filters (n)" count, pagination reset, and Clear all still work.
- [ ] **Step 4: Commit** (only when the user asks): `git add public/styles.css && git commit -m "Style multi-select filter widget"`
