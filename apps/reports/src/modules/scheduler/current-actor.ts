import "server-only";

import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { hasPermission } from "@/lib/permissions";
import { schedulerReadPool } from "./db";
import { legacyUserName, pickDisplayName } from "./service/display-name";

// The bridge between this app's signed-in user and the Scheduler module (docs/MODULES.md,
// docs/scheduler/SPEC.md section 6). Everything here comes from the session and the database,
// never from anything a browser sends.

export type SchedulerActor = {
  /** This app's User.id. */
  userId: number;
  /** Written to task_history.changed_by and task_comments.author_name (service/display-name.ts). */
  name: string;
  email: string;
  /** Employee.id, the same id as team_members.employee_id. Null when the login is not linked to a roster person. */
  employeeId: number | null;
  canView: boolean;
  canEdit: boolean;
  isAdmin: boolean;
  canSeeMoney: boolean;
  /** ELT: all-access in this app, so all-access in the module. Decided here and nowhere else. */
  allAccess: boolean;
};

export async function schedulerActor(session: Session): Promise<SchedulerActor> {
  const userId = Number(session.user.id);
  if (!Number.isInteger(userId) || userId <= 0) throw new Error("We couldn't tell who you are — sign in again.");
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, name: true, employeeId: true, employee: { select: { name: true } } },
  });
  if (!user) throw new Error("We couldn't tell who you are — sign in again.");

  const email = user.email.trim().toLowerCase();
  const legacyName = await legacyUserName(schedulerReadPool(), { reportsUserId: userId, email });
  const role = session.user.role;
  return {
    userId,
    name: pickDisplayName({ legacyName, userName: user.name, employeeName: user.employee?.name ?? null, email }),
    email,
    employeeId: user.employeeId ?? null,
    canView: hasPermission(role, "scheduler:view"),
    canEdit: hasPermission(role, "scheduler:edit"),
    isAdmin: hasPermission(role, "scheduler:admin"),
    canSeeMoney: hasPermission(role, "scheduler:money"),
    allAccess: role === "ELT",
  };
}
