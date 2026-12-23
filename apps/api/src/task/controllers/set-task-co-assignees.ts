import { asc, eq } from "drizzle-orm";
import db from "../../database";
import { taskCoAssigneeTable } from "../../database/schema";
import { publishEvent } from "../../events";
import {
  getCoAssignees,
  normalizeCoAssigneeIds,
  writeCoAssignees,
} from "../co-assignees";
import { withLockedTask } from "./with-locked-task";

async function setTaskCoAssignees({
  id,
  userIds,
  currentUserId,
}: {
  id: string;
  userIds: string[];
  currentUserId: string;
}) {
  const {
    before,
    after,
    workspaceId,
  } = await withLockedTask(id, async (tx, task) => {
    const rows = await tx
      .select({ userId: taskCoAssigneeTable.userId })
      .from(taskCoAssigneeTable)
      .where(eq(taskCoAssigneeTable.taskId, id))
      .orderBy(asc(taskCoAssigneeTable.createdAt));
    const currentIds = rows.map((row) => row.userId);
    const nextIds = normalizeCoAssigneeIds(userIds, task.userId);
    const unchanged =
      currentIds.length === nextIds.length &&
      nextIds.every((userId) => currentIds.includes(userId));
    if (!unchanged) {
      await writeCoAssignees(tx, task, nextIds);
    }
    return { task, currentIds, nextIds, changed: !unchanged };
  });

  if (after.changed) {
    const addedUserIds = after.nextIds.filter(
      (userId) => !after.currentIds.includes(userId),
    );
    const removedUserIds = after.currentIds.filter(
      (userId) => !after.nextIds.includes(userId),
    );
    await publishEvent("task.co_assignees_changed", {
      taskId: id,
      projectId: before.projectId,
      workspaceId,
      userId: currentUserId,
      title: before.title,
      addedUserIds,
      removedUserIds,
    });
    await publishEvent("task.updated", {
      taskId: id,
      projectId: before.projectId,
      title: before.title,
      status: before.status,
      userId: currentUserId,
    });
  }

  const coAssignees = (await getCoAssignees([id])).get(id) ?? [];
  return { ...after.task, coAssignees };
}

export default setTaskCoAssignees;
