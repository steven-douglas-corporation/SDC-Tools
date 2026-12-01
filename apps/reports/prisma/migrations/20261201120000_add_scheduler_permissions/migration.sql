-- ── The Scheduler module gets its four permissions ───────────────────────────
--
-- New route /scheduler, the SDC Scheduler rebuilt as a module of this app
-- (docs/scheduler/SPEC.md section 6). scheduler:view reads every screen,
-- scheduler:edit changes tasks, team and projects, scheduler:admin is Setup and
-- the admin settings, scheduler:money shows contract value and milestone amounts.
--
-- All four are seeded OFF for every editable role, so on deploy nobody but ELT (the
-- wildcard in lib/permissions.ts) holds them. The module is also hidden unless
-- SCHEDULER_EXPERIMENTAL=1 is set on the server, which production does not set.
-- Opening it to a pilot role is a tick on /admin/permissions, not a code change.
--
-- MUST ship in the SAME deploy as the code that reads it (lib/permissions.ts,
-- route-permissions.ts). Nothing here is destructive: no existing row is modified.
--
-- An explicit row per (role, permission), like every other permission, so the matrix has no
-- gaps. The no-op ON DUPLICATE KEY makes this safe to re-run.
INSERT INTO `RolePermission` (`role`, `permission`, `enabled`, `updatedAt`, `updatedByEmail`)
VALUES
  ('ALL',     'scheduler:view',  FALSE, NOW(), 'migration:20261201120000'),
  ('MANAGER', 'scheduler:view',  FALSE, NOW(), 'migration:20261201120000'),
  ('PM',      'scheduler:view',  FALSE, NOW(), 'migration:20261201120000'),
  ('SALES',   'scheduler:view',  FALSE, NOW(), 'migration:20261201120000'),
  ('ALL',     'scheduler:edit',  FALSE, NOW(), 'migration:20261201120000'),
  ('MANAGER', 'scheduler:edit',  FALSE, NOW(), 'migration:20261201120000'),
  ('PM',      'scheduler:edit',  FALSE, NOW(), 'migration:20261201120000'),
  ('SALES',   'scheduler:edit',  FALSE, NOW(), 'migration:20261201120000'),
  ('ALL',     'scheduler:admin', FALSE, NOW(), 'migration:20261201120000'),
  ('MANAGER', 'scheduler:admin', FALSE, NOW(), 'migration:20261201120000'),
  ('PM',      'scheduler:admin', FALSE, NOW(), 'migration:20261201120000'),
  ('SALES',   'scheduler:admin', FALSE, NOW(), 'migration:20261201120000'),
  ('ALL',     'scheduler:money', FALSE, NOW(), 'migration:20261201120000'),
  ('MANAGER', 'scheduler:money', FALSE, NOW(), 'migration:20261201120000'),
  ('PM',      'scheduler:money', FALSE, NOW(), 'migration:20261201120000'),
  ('SALES',   'scheduler:money', FALSE, NOW(), 'migration:20261201120000')
ON DUPLICATE KEY UPDATE `id` = `id`;
