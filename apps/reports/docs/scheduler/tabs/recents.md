# Recents — discovery

What the old Scheduler's **Recents** tab does today, written so the module can rebuild it without
reading the old code again. Step A of the build (see [../SPEC.md](../SPEC.md) and
[../PARITY.md](../PARITY.md)). Most of its parts are shared with the Projects page:
[projects.md](projects.md). [favorites.md](favorites.md) is its twin.

- **Old code** (under `SDC_Scheduler/`): `public/index.html` 45–55 (sidebar button
  `data-view="recents"`, a clock outline, hover "Recently opened schedules"), 257–262
  (`#view-recents` placeholder that the render replaces); `public/app.js` ~9,596–9,598
  (`loadProjectTabs`: read, cut to 10), ~9,608–9,616 (`saveProjectTabs`), ~9,632–9,637
  (`recordRecentProject`), ~14,182–14,224 (`renderRecentsPage`), ~34,777 (`setView`). Callers of
  `recordRecentProject`: ~9,865 (promote), ~13,650 (Projects row), ~14,168 (Favorites row), ~14,212
  (Recents row), ~16,719 (new Sales schedule), ~16,880 (new schedule), ~22,106 (a project note on
  Notes & Actions), ~30,070 (`openScheduleFromMyWork`).
- **Checked against:** Rev 13.40 (top entry of `public/release-notes.js`, 2026-11-30), on
  2026-12-01, by reading code. No server endpoint is involved. No browser session was used.
- **Size:** about 55 lines of old browser code. Rebuild: **S**, once the Projects page's row and
  "open schedule" action exist.

**This repository is public:** no customer names, people's names, prices or secrets, even if the
old code's comments contain them. Say "a customer", "an engineer".

---

## 1. Purpose

The last ten schedules opened in this browser, newest first, so a person can get back to what
they were just looking at. Used by anyone moving between a few jobs during the day.

## 2. What is on screen

- Title "Recents"; sub-line "Last `N` opened schedule(s)".
- One flat list, one row per recent:

  | Column | Width class | Shows |
  | --- | --- | --- |
  | Template mark | icon | ★ if the project is a template |
  | Name | wide text, takes the rest | project name |
  | "open" badge | small | when it is an open tab this session |
  | Star | icon, 26 px | ☆ / ★ favourite toggle (no hover text) |

- Empty: "No recents yet. Open a schedule from the Projects page to start tracking."
- No search, filter, sort control, timestamps or loading state. (The Projects page has an unused
  helper that would have labelled rows "opened just now"; nothing shows a time.)
- **Remembered:** per browser, `localStorage.sdcRecentProjects` (JSON array of names, at most 10).
  Scroll position in `localStorage.sdcScroll_recents`.

## 3. Actions

| Action | How | Effect | Endpoint | Tables / settings written | Role needed |
| --- | --- | --- | --- | --- | --- |
| Open a schedule | Click a row | Adds the tab, sets active project and workspace, moves it to the top of Recents, shows the Schedule. Does not leave My work or list modes. | none | `sessionStorage` tabs, `localStorage.sdcRecentProjects` | any |
| Star / unstar | Click ☆ / ★ | Same as on Projects (see [favorites.md](favorites.md)); the page redraws | none | `localStorage.sdcFavoriteProjects` | any |

No clear-list action and no way to remove one entry. No right-click menu.

## 4. Rules

All in the browser.

- **R1. What counts as a visit** (`recordRecentProject`). Only these opens: a Projects row or its
  OPEN button; a Favorites or Recents row; creating a schedule (both dialogs); promoting a Sales
  schedule; clicking a project note on Notes & Actions; opening a job from My work's right-click.
  **Not** counted: clicking a project tab in the tab strip, opening from Key Dates or FAT behind the
  quote, a deep link from Reports (`?job=`), restoring tabs after a reload, the All-projects
  schedule.
- **R2. List shape**: newest first, no duplicates (a revisit moves the name to the top), capped at
  10. Example: recents `[A, B, C]`, open C → `[C, A, B]`; with ten stored, opening a new K drops
  the oldest.
- **R3. What is shown** (`renderRecentsPage`): stored names that have at least one task loaded; a
  deleted or renamed name is hidden but still takes one of the ten places until pushed out. So the
  page can show fewer than ten even after ten opens.
- **R4. Storage is per browser**, not per user, not on the server; trimmed to 10 again on load.
- **R5. Rename** does not move the entry (the old name is hidden by R3; the new name appears on its
  next open).

## 5. Data

- **Reads:** `localStorage.sdcRecentProjects` at the first task load; `state.tasks` to hide names
  with no tasks; `localStorage.sdcFavoriteProjects` for the star state.
- **Writes:** `localStorage.sdcRecentProjects` on every counted open (R1), through
  `saveProjectTabs`.
- **Live updates:** none.
- **Joins by name:** entirely.

## 6. Who sees what

Every role sees and fills their own browser's list; nothing reaches the server. No money. Not part
of the portal or share links.

## 7. Links to other tabs and screens

- **Out:** the Schedule view for the clicked project.
- **In:** sidebar clock "Recents". Filled by the opens listed in R1, from Projects, Favorites,
  Recents, the create dialogs, Promote, Notes & Actions and My work.

## 8. Reuse candidates

- The Projects page's **project row** and a single **open schedule** action
  ([projects.md](projects.md) section 8). Recording the visit inside that one action fixes R1's gaps.
- Per-person storage: as for Favorites (`src/lib/nav-order.ts` pattern in the browser, or a new
  per-user store).
- `components/ui/EmptyState.tsx`.

## 9. Overlap with Reports today

Partial. Reports remembers recently used open pages for its split view and tab bar
(`components/NavItemMenu.tsx`: "Open instances of this page, most-recently-used first";
`lib/workspace.ts`), but nothing lists recently opened jobs. The module's schedule pages are
ordinary Reports pages, so the tab bar will already remember open schedules; Recents is still a
separate list of the last ten jobs.

## 10. Quirks and bugs

| What | Where | Keep while both apps run, or fix? |
| --- | --- | --- |
| Switching project tabs, Key Dates, FAT behind the quote and Reports deep links do not count as visits | R1 | Fix (record in the shared open action); confirm with the owner |
| Hidden stale names still use up the ten places | R3 | Fix (prune on load) |
| Per browser only; the module starts empty on its own origin | R4 | Owner's call |
| Leading ★ marks a template, next to the favourite star | `renderRecentsPage` | Fix |
| The star button has no hover text (Favorites and Projects have one) | `renderRecentsPage` | Fix |
| Opening from here does not leave My work or list modes | `renderRecentsPage` | Fix |
| Row is `role="button" tabindex="0"` but Enter does nothing | `renderRecentsPage` | Fix |

## 11. Parity checklist

- [ ] Opening a job from Projects puts it at the top of Recents.
- [ ] Opening it again moves it to the top without a duplicate.
- [ ] An eleventh distinct open drops the oldest.
- [ ] Opening from Favorites and from Recents also records it.
- [ ] Creating a schedule records it.
- [ ] Clicking a project tab does not record it (old behaviour; drop this line if the owner agrees to fix R1).
- [ ] Star toggle here matches Favorites and Projects.
- [ ] "open" badge and template ★ shown as on Favorites.
- [ ] Empty message on a browser with no history.

## 12. Open questions

1. Should every way of opening a schedule count as a visit (tab clicks, Key Dates, deep links)?
2. Per browser or per user? Same decision as Favorites.
3. Keep the cap at 10?
4. Would "opened 2 hours ago" be useful? The old app stores no time.
