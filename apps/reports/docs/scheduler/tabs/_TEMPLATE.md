# <Tab name> — discovery

What the old Scheduler's **<Tab name>** does today, written so the module can rebuild it without
reading the old code again. Step A of the build (see [../SPEC.md](../SPEC.md) and
[../PARITY.md](../PARITY.md)). One file per tab, all in this shape, so the component plan (step B)
can line them up.

- **Old code:** files and approximate line ranges (e.g. `SDC_Scheduler/public/app.js` ~12,400–13,900,
  `routes/financials.js`). Name the main functions.
- **Checked against:** Rev <x.xx> (top entry of `public/release-notes.js`), <date>.
- **Size:** rough lines of old code behind this tab, and a guess at rebuild size (S / M / L / XL).

**This repository is public:** no customer names, people's names, prices or secrets, even if the
old code's comments contain them. Say "a customer", "an engineer".

---

## 1. Purpose

Two or three sentences: what the tab is for and who uses it day to day (PM, engineer, department
lead, ELT, service, shop, customer).

## 2. What is on screen

Regions top to bottom, left to right. For each table or grid: its columns in order, with what each
shows and its rough width class (wide text / date / number / icon). Controls: filters, toggles,
view modes, sort, search, and their defaults. Empty and loading states. What is remembered between
visits (and where: `localStorage` key, `settings` key).

## 3. Actions

One row per thing a person can do.

| Action | How (click, right-click, drag, key) | Effect | Endpoint | Tables / settings written | Role needed |
| ------ | ----------------------------------- | ------ | -------- | ------------------------- | ----------- |

Include confirmations, undo, and what refreshes afterwards.

## 4. Rules

Every business rule the tab applies, each with its old-code pointer (function name + file) and one
worked example with real-looking numbers. Calculations, derived statuses, colours that mean
something, sort orders, what counts as overdue / over-allocated / ready, date maths. Say which rules
run in the browser (`app.js`) and which on the server; browser-only rules are the ones most at risk
of being missed.

## 5. Data

- **Reads:** endpoints, tables and columns, `settings` keys, Total ETO or Reports calls, with when
  they are fetched (on open, on every change, polled).
- **Writes:** endpoints, tables and columns, `settings` keys.
- **Live updates:** socket events listened to and emitted.
- **Joins by name:** where a project or person is matched by name string rather than id.

## 6. Who sees what

Viewer / editor / admin differences; dollars (ELT only); customer share link and portal scope; any
client-side-only gate (a password prompt, a hidden button) that the server does not enforce.

## 7. Links to other tabs and screens

Where this tab sends people (opens a schedule, a drawer, another tab) and what sends people here.

## 8. Reuse candidates

For step B. Patterns on this tab that other tabs also have, described generically: "editable
table with drag-to-reorder and add-row-below", "project picker with workspace tabs", "drawer with a
form", "month grid", "person card board", "status pill", "date cell editor", "xlsx import".
For each, name the other tabs you saw it on, and any **existing Reports component** that already
does it (`apps/reports/src/components/**`, `components/ui/**`, the tracker module), with its path.
Also note logic shared with other tabs (e.g. over-allocation, milestone amounts).

## 9. Overlap with Reports today

Anything this tab shows that Reports already has (procurement, open POs, hours, roster, Build
Readiness, ETO data). Say whether the module should reuse Reports' version, or why not.

## 10. Quirks and bugs

| What | Where | Keep while both apps run, or fix? |
| ---- | ----- | --------------------------------- |

Keep = the other app relies on it or users expect it. Fix = a defect nobody depends on.

## 11. Parity checklist

Checkboxes a builder ticks on the side-by-side rig (old app on 4003, module on 4006, same seeded
data). Each line is one observable behaviour, specific enough to test:

- [ ] ...

## 12. Open questions

Things the code does not answer, or that need the owner's decision.
