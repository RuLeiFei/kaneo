import { asc, eq, inArray, or, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../database";
import {
  taskCoAssigneeTable,
  taskTable,
  userTable,
} from "../database/schema";
import type { DbOrTx } from "../project-access/db-or-tx";
import {
  assertAssignableUser,
  getProjectWorkspaceId,
} from "../utils/assert-assignable-user";

export type CoAssignee = {
  id: string;
  name: string;
  image: string | null;
};

export const MAX_CO_ASSIGNEES = 20;

export async function getCoAssignees(
  taskIds: string[],
  database: DbOrTx = db,
): Promise<Map<string, CoAssignee[]>> {
  const byTask = new Map<string, CoAssignee[]>();
  if (taskIds.length === 0) return byTask;

  for (let offset = 0; offset < taskIds.length; offset += 500) {
    const chunk = taskIds.slice(offset, offset + 500);
    const rows = await database
      .select({
        taskId: taskCoAssigneeTable.taskId,
        id: userTable.id,
        name: userTable.name,
        image: userTable.image,
      })
      .from(taskCoAssigneeTable)
      .innerJoin(userTable, eq(taskCoAssigneeTable.userId, userTable.id))
      .where(inArray(taskCoAssigneeTable.taskId, chunk))
      .orderBy(
        asc(taskCoAssigneeTable.taskId),
        asc(taskCoAssigneeTable.createdAt),
        asc(userTable.name),
      );
    for (const row of rows) {
      const list = byTask.get(row.taskId) ?? [];
      list.push({ id: row.id, name: row.name, image: row.image });
      byTask.set(row.taskId, list);
    }
  }
  return byTask;
}

export async function getTaskAssigneeIds(
  task: { id: string; userId: string | null },
  database: DbOrTx = db,
): Promise<string[]> {
  const rows = await database
    .select({ userId: taskCoAssigneeTable.userId })
    .from(taskCoAssigneeTable)
    .where(eq(taskCoAssigneeTable.taskId, task.id))
    .orderBy(asc(taskCoAssigneeTable.createdAt));
  const ids = [
    ...(task.userId ? [task.userId] : []),
    ...rows.map((row) => row.userId),
  ];
  return [...new Set(ids)];
}

export function hasTaskAssignee(userId: string) {
  return or(
    eq(taskTable.userId, userId),
    sql`exists (select 1 from ${taskCoAssigneeTable} where ${taskCoAssigneeTable.taskId} = ${taskTable.id} and ${taskCoAssigneeTable.userId} = ${userId})`,
  )!;
}

export function normalizeCoAssigneeIds(
  userIds: string[],
  primaryId: string | null | undefined,
): string[] {
  const primary = primaryId?.trim() || null;
  const normalized = [
    ...new Set(
      userIds
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id !== primary),
    ),
  ];
  if (normalized.length > MAX_CO_ASSIGNEES) {
    throw new HTTPException(400, {
      message: `A task can have at most ${MAX_CO_ASSIGNEES} co-assignees`,
    });
  }
  return normalized;
}

export async function writeCoAssignees(
  database: DbOrTx,
  task: { id: string; projectId: string; userId: string | null },
  userIds: string[],
): Promise<string[]> {
  const normalized = normalizeCoAssigneeIds(userIds, task.userId);
  const workspaceId = await getProjectWorkspaceId(task.projectId, database);
  for (const userId of normalized) {
    await assertAssignableUser(
      userId,
      workspaceId,
      task.projectId,
      database,
    );
  }
  await database
    .delete(taskCoAssigneeTable)
    .where(eq(taskCoAssigneeTable.taskId, task.id));
  if (normalized.length > 0) {
    const now = Date.now();
    await database.insert(taskCoAssigneeTable).values(
      normalized.map((userId, index) => ({
        taskId: task.id,
        userId,
        createdAt: new Date(now + index),
      })),
    );
  }
  return normalized;
}

export async function removeCoAssignee(
  database: DbOrTx,
  taskId: string,
  userId: string,
): Promise<void> {
  await database
    .delete(taskCoAssigneeTable)
    .where(
      sql`${taskCoAssigneeTable.taskId} = ${taskId} and ${taskCoAssigneeTable.userId} = ${userId}`,
    );
}
