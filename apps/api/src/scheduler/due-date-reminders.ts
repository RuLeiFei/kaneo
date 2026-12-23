import { and, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import db from "../database";
import {
  columnTable,
  projectTable,
  taskReminderSentTable,
  taskTable,
  userNotificationPreferenceTable,
  workspaceUserTable,
} from "../database/schema";
import {
  persistNotification,
  dispatchNotification,
} from "../notification/controllers/create-notification";
import { getCoAssignees } from "../task/co-assignees";
import { workspaceIsActive } from "../workspace/archive/active-workspace-sql";
import { isReminderDue, remainingLeadMinutes } from "./reminder-timing";

type ReminderType = "configured_before" | "overdue";

const reminders = [
  { type: "configured_before", notificationType: "due_date_reminder" },
  { type: "overdue", notificationType: "task_overdue" },
] as const;

async function getCandidateTasks() {
  return db
    .select({
      id: taskTable.id,
      title: taskTable.title,
      userId: taskTable.userId,
      dueDate: taskTable.dueDate,
      projectId: taskTable.projectId,
      workspaceId: projectTable.workspaceId,
    })
    .from(taskTable)
    .innerJoin(projectTable, eq(projectTable.id, taskTable.projectId))
    .leftJoin(columnTable, eq(taskTable.columnId, columnTable.id))
    .where(
      and(
        isNotNull(taskTable.dueDate),
        ne(taskTable.status, "archived"),
        or(isNull(columnTable.isFinal), eq(columnTable.isFinal, false)),
        workspaceIsActive(projectTable.workspaceId),
      ),
    );
}

async function processReminder(
  task: {
    id: string;
    title: string;
    dueDate: Date;
    projectId: string;
  },
  userId: string,
  reminderType: ReminderType,
  notificationType: "due_date_reminder" | "task_overdue",
  leadTimeMinutes: number,
) {
  const now = new Date();
  if (
    !isReminderDue({
      dueDate: task.dueDate,
      leadTimeMinutes,
      now,
    })
  ) {
    return;
  }
  const remaining = remainingLeadMinutes(task.dueDate, now);
  const reminderKey = `${reminderType}:${userId}`;

  const notification = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .insert(taskReminderSentTable)
      .values({
        taskId: task.id,
        reminderType: reminderKey,
      })
      .onConflictDoNothing({
        target: [
          taskReminderSentTable.taskId,
          taskReminderSentTable.reminderType,
        ],
      })
      .returning();
    if (!claimed) return null;

    const created = await persistNotification(
      {
        userId,
        type: notificationType,
        eventData: {
          taskTitle: task.title,
          reminderType,
          leadTimeMinutes: reminderType === "overdue" ? 0 : remaining,
          dueDate: task.dueDate.toISOString(),
        },
        resourceId: task.id,
        resourceType: "task",
      },
      tx,
    );
    if (!created) {
      await tx
        .delete(taskReminderSentTable)
        .where(eq(taskReminderSentTable.id, claimed.id));
    }
    return created;
  });
  if (notification) await dispatchNotification(notification);
}

async function processReminderType(
  now: Date,
  reminderType: ReminderType,
  notificationType: "due_date_reminder" | "task_overdue",
) {
  const tasks = (await getCandidateTasks()).filter(
    (task): task is typeof task & { dueDate: Date } => task.dueDate !== null,
  );
  if (tasks.length === 0) return;

  const coAssignees = await getCoAssignees(
    tasks.map((task) => task.id),
  );
  const assignments: Array<{ task: (typeof tasks)[number]; userId: string }> = [];
  for (const task of tasks) {
    const recipientIds = [
      ...(task.userId ? [task.userId] : []),
      ...(coAssignees.get(task.id) ?? []).map((person) => person.id),
    ];
    for (const userId of new Set(recipientIds)) {
      assignments.push({ task, userId });
    }
  }
  if (assignments.length === 0) return;

  const userIds = [...new Set(assignments.map((item) => item.userId))];
  const workspaceIds = [...new Set(tasks.map((task) => task.workspaceId))];

  const [preferences, memberships] = await Promise.all([
    db
      .select({
        userId: userNotificationPreferenceTable.userId,
        dueDateReminderEnabled:
          userNotificationPreferenceTable.dueDateReminderEnabled,
        dueDateReminderLeadTimeMinutes:
          userNotificationPreferenceTable.dueDateReminderLeadTimeMinutes,
      })
      .from(userNotificationPreferenceTable)
      .where(inArray(userNotificationPreferenceTable.userId, userIds)),
    db
      .select({
        workspaceId: workspaceUserTable.workspaceId,
        userId: workspaceUserTable.userId,
      })
      .from(workspaceUserTable)
      .where(
        and(
          inArray(workspaceUserTable.userId, userIds),
          inArray(workspaceUserTable.workspaceId, workspaceIds),
        ),
      ),
  ]);

  const preferenceMap = new Map(preferences.map((pref) => [pref.userId, pref]));
  const memberKeys = new Set(
    memberships.map((member) => `${member.workspaceId}:${member.userId}`),
  );

  for (const { task, userId } of assignments) {
    if (!memberKeys.has(`${task.workspaceId}:${userId}`)) continue;
    const preference = preferenceMap.get(userId);
    if (preference?.dueDateReminderEnabled === false) continue;
    const leadTimeMinutes =
      reminderType === "overdue"
        ? 0
        : (preference?.dueDateReminderLeadTimeMinutes ?? 1440);
    await processReminder(
      task,
      userId,
      reminderType,
      notificationType,
      leadTimeMinutes,
    );
  }
}

export async function checkDueDateReminders(): Promise<{ degraded: boolean }> {
  const now = new Date();
  let degraded = false;

  for (const reminder of reminders) {
    try {
      await processReminderType(
        now,
        reminder.type,
        reminder.notificationType,
      );
    } catch (error) {
      degraded = true;
      console.error("Failed to query tasks for due date reminders", {
        reminderType: reminder.type,
        error,
      });
    }
  }

  return { degraded };
}
