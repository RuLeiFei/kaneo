import { eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { withLockedTask } from "./with-locked-task";
import { taskTable } from "../../database/schema";
import {
  publishTaskMutation,
  recordTaskMutation,
} from "./task-mutation-effects";
import {
  assertAssignableUser,
  getProjectWorkspaceId,
} from "../../utils/assert-assignable-user";
import { getCoAssignees, removeCoAssignee } from "../co-assignees";

async function updateTaskAssignee({
  id,
  userId,
  currentUserId,
}: {
  id: string;
  userId: string | null;
  currentUserId: string;
}) {
  const {
    before: existingTask,
    after: updatedTask,
    workspaceId,
  } = await withLockedTask(id, async (tx, existingTask) => {
    const nextAssigneeId = userId?.trim() || null;
    if (existingTask.userId === nextAssigneeId) {
      return existingTask;
    }

    if (nextAssigneeId) {
      await assertAssignableUser(
        nextAssigneeId,
        await getProjectWorkspaceId(existingTask.projectId, tx),
        existingTask.projectId,
        tx,
      );
    }

    const [updatedTask] = await tx
      .update(taskTable)
      .set({ userId: nextAssigneeId })
      .where(eq(taskTable.id, id))
      .returning();

    if (!updatedTask) {
      throw new HTTPException(500, {
        message: "Failed to update task assignee",
      });
    }

    if (nextAssigneeId) {
      await removeCoAssignee(tx, id, nextAssigneeId);
    }

    await recordTaskMutation(
      tx,
      existingTask,
      { userId: nextAssigneeId },
      currentUserId,
    );

    return updatedTask;
  });

  await publishTaskMutation(existingTask, updatedTask, currentUserId, {
    workspaceId,
    fields: ["userId"],
  });

  const coAssignees = (await getCoAssignees([id])).get(id) ?? [];
  return { ...updatedTask, coAssignees };
}

export default updateTaskAssignee;
