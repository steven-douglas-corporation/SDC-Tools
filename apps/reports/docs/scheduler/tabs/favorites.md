# Favorites — discovery

What the old Scheduler's **Favorites** tab does today, written so the module can rebuild it without
reading the old code again. Step A of the build (see [../SPEC.md](../SPEC.md) and
[../PARITY.md](../PARITY.md)). Most of its parts are shared with the Projects page:
[projects.md](projects.md). [recents.md](recents.md) is its twin.

- **Old code** (under `SDC_Scheduler/`): `public/index.html` 38–44 (sidebar button
  `data-view="favorites"`, a white text ★), 250–256 (`#view-favorites`, a "coming soon" placeholder
  that the render replaces); `public/app.js` ~9,592–9,595 (`loadProjectTabs`: read),
  ~9,608–9,616 (`saveProjectTabs`: write), ~9,618–9,630 (`toggleFavoriteProject`), ~14,139–14,180
  (`renderFavoritesPage`), ~34,776 (`setView`), ~15,945–15,947 (delete redraws it).
- **Checked against:** Rev 13.40 (top entry of `public/release-notes.js`, 2026-11-30), on
  2026-12-01, by reading code. No server endpoint is involved. No browser session was used.
- **Size:** about 60 lines of old browser code (plus shared row CSS). Rebuild: **S**, once the
  Projects page's row and "open schedule" action exist.

**This repository is public:** no customer names, people's names, prices or secrets, even if the
old code's comments contain them. Say "a customer", "an engineer".

---

## 1. Purpose

A short list of the schedules a person has starred, so they can jump to the few jobs they work on
without scrolling the Projects page. Used by PMs and leads who follow a handful of jobs.

## 2. What is on screen

- Title "Favorites"; sub-line "`N` starred schedule(s)".
- One flat list (styled like an expanded Projects workspace, no header), one row per favourite:

  | Column | Width class | Shows |
  | --- | --- | --- |
  | Template mark | icon | ★ if the project is a template, else blank |
  | Name | wide text, takes the rest | project name |
  | "open" badge | small | shown when the project is an open tab this session |
  | Star | icon, 26 px | ★ (click to unstar), hover "Unfavorite" |

  No job number, customer or status columns (unlike Projects), and no OPEN button.
- Empty: "No favorites yet. Click the ☆ next to any schedule on the Projects page to star it."
- No search, filter, sort control or loading state.
- **Remembered:** the list itself, per browser, in `localStorage.sdcFavoriteProjects` (JSON array
  of project names). Scroll position in `localStorage.sdcScroll_favorites`.

## 3. Actions

| Action | How | Effect | Endpoint | Tables / settings written | Role needed |
| --- | --- | --- | --- | --- | --- |
| Open a schedule | Click a row | Adds the tab, sets active project and workspace, records a recent, shows the Schedule. Does not leave My work or list modes (the Projects page does). | none | `sessionStorage` tabs, `localStorage.sdcRecentProjects` | any |
| Unstar | Click ★ | Removes it; the page redraws at once. No confirmation, no undo. | none | `localStorage.sdcFavoriteProjects` | any |
| Star | From the Projects page or the Recents page (☆) | Adds it to the **top** of the list | none | same | any |

No right-click menu on this page (the Projects page has one).

## 4. Rules

All in the browser.

- **F1. Order** (`toggleFavoriteProject`): newest star first (`unshift`). No other sort; there is
  no way to reorder. Example: star A, then B, then C → the page reads C, B, A. Unstar B and star it
  again → B, C, A.
- **F2. What is shown** (`renderFavoritesPage`): stored names that have at least one task in the
  loaded task list. A name with no tasks (deleted, renamed, or a projects row that has no lines
  yet) is hidden but **stays stored**. The count is of shown rows.
- **F3. Storage is per browser**, not per user and not on the server. Two people on one PC share
  stars; one person on two PCs has two lists.
- **F4. Toggling from any page** redraws whichever of Projects, Favorites or Recents is showing.
- **F5. Delete** removes the project from tabs, templates and the workspace map, but not from
  favourites (hidden by F2). **Rename** moves the open tab, template mark and workspace to the new
  name, but not the star: the renamed schedule loses its star.

## 5. Data

- **Reads:** `localStorage.sdcFavoriteProjects` at the first task load (`loadProjectTabs`), and
  `state.tasks` (from `GET /api/tasks`) to hide names with no tasks.
- **Writes:** `localStorage.sdcFavoriteProjects` (whole array rewritten by `saveProjectTabs`,
  together with the other tab and workspace keys).
- **Live updates:** none. Another browser's stars are never seen.
- **Joins by name:** entirely; the list is project names.

## 6. Who sees what

Every role, including viewers, can star: nothing is sent to the server. Nothing is
money-related. Not part of the customer portal or share links.

## 7. Links to other tabs and screens

- **Out:** the Schedule view for the clicked project.
- **In:** sidebar ★ "Favorites". Stars are set on the Projects page (each row's ☆) and on
  Recents.

## 8. Reuse candidates

- The **project row** and the **open schedule** action from the Projects page
  ([projects.md](projects.md) section 8). One shared "open schedule" action would also fix the
  inconsistencies listed in section 10.
- A **per-user starred list**: Reports keeps comparable per-person choices in the browser
  (`src/lib/nav-order.ts`, localStorage `sdc-nav-order-v1`) or in cookies (`src/lib/sidebar-prefs.ts`).
  There is no per-user preferences table in `prisma/schema.prisma` today (`SavedView` is shared or
  team-default only).
- `components/ui/EmptyState.tsx` for the empty message.

## 9. Overlap with Reports today

None. Reports has no starred jobs or projects.

## 10. Quirks and bugs

| What | Where | Keep while both apps run, or fix? |
| --- | --- | --- |
| Stars live in the browser, so they do not follow a person, and the module (another origin) starts with none | `loadProjectTabs`, `saveProjectTabs` | Owner's call (section 12) |
| Renaming a project drops its star | `renameProject` | Fix |
| Deleted or renamed names stay stored forever, hidden | `renderFavoritesPage` | Fix (prune on load) |
| A schedule whose projects row has no tasks yet cannot appear here | F2 | Fix |
| The leading ★ marks a template, right beside the favourite ★; easy to misread | `renderFavoritesPage` | Fix (use the Projects page's row) |
| Opening from here does not leave My work or list modes; the Projects page does | `renderFavoritesPage` | Fix (shared open action) |
| Row is `role="button" tabindex="0"` but Enter does nothing | `renderFavoritesPage` | Fix |
| Fewer columns than the Projects row (no job #, customer, status, OPEN) | `renderFavoritesPage` | Ask; the module would naturally reuse the full row |

## 11. Parity checklist

- [ ] Starring on Projects puts the job at the top of Favorites; the count says "1 starred schedule".
- [ ] Unstarring here removes the row at once, and Projects shows ☆ again.
- [ ] Order is newest star first.
- [ ] Clicking a row opens the schedule and it becomes the first Recent.
- [ ] "open" badge on a project that is an open tab.
- [ ] Template ★ mark on a starred template.
- [ ] Empty message when nothing is starred.
- [ ] A starred project that is deleted disappears from the list.

## 12. Open questions

1. Keep stars per browser (true parity), or per user in the database? Per user is what people
   expect, but it is new storage: a new `settings` key would be read by the old app too, so a
   module-owned table or a Reports-side preference is safer while both run.
2. Should the module offer a one-time "bring my stars over" (paste or upload) from the old app, or
   start empty?
3. Should Favorites show the same columns as Projects (job #, customer, status)?
4. Should stars be reorderable (drag), or stay newest first?
