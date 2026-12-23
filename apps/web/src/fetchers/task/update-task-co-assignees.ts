import { client } from "@kaneo/libs";
import { HttpError } from "@/lib/http-error";

async function updateTaskCoAssignees(taskId: string, userIds: string[]) {
  const response = await client.task[":id"]["co-assignees"].$put({
    param: { id: taskId },
    json: { userIds },
  });

  if (!response.ok) {
    throw await HttpError.fromResponse(response);
  }

  return response.json();
}

export default updateTaskCoAssignees;
