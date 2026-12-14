# Multi-select filters (admin table) — design

Status: approved by user 2026-11-17.

## Intent
Admin table "select" filters (Project Category, Priority, Status, Business Segment, W/N, Risk to Est. Completion Date) accept several values at once, behaving like the Work Order Status filter in Key Lime `kl-worp-work-orders` (`MultiSelectFilterComponent`): dropdown stays open while ticking, chips for picks, in-list search, empty = no filter, multiple picks OR'd.

## Goals / non-goals
- Goals: multi-select for the six `type: "select"` fields; single pick behaves as today.
- Non-goals: grouped options, changes to text / date / number-range filters, a UI library.
- Anti-goal: regressing the "Filters (n)" count, page reset, or Clear all.

## Approaches
1. **Small dependency-free widget in `public/admin.html`** (chosen) — static page, no framework, six filters.
2. Third-party multi-select library — overkill, adds a dependency to a no-build page.

## Design (my calls)
- Filter shape `{ eq }` -> `{ in: [...] }`; `matches()` passes if the row value is in the list; `setFilter` removes the filter when the list is empty.
- Widget: box showing chips or "Any"; opens a checkbox list with a search input; stays open while ticking; closes on outside click / Escape; keyboard accessible (`aria-expanded`, real checkboxes).
- `clearAll()` must reset the widgets (it currently only resets `input`/`select`).
- Styles reuse `.ffield` / `.fgrid`; new rules in `public/styles.css`.
- Files: `public/admin.html`, `public/styles.css`. Verify in the browser.

## Left to the builder
Exact markup/CSS, chip overflow handling, and how widget state is reset.
