import { useMutation, useQueryClient } from "@tanstack/react-query";
import updateTaskCoAssignees from "@/fetchers/task/update-task-co-assignees";
import { invalidateMyWork } from "@/lib/invalidate-my-work";
import { isPerTaskRelationQuery } from "@/lib/relation-query-keys";

export function useUpdateTaskCoAssignees() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      taskId,
      userIds,
    }: {
      taskId: string;
      projectId: string;
      userIds: string[];
    }) => updateTaskCoAssignees(taskId, userIds),
    onSuccess: (_, variables) => {
      invalidateMyWork(queryClient);
      queryClient.invalidateQueries({
        queryKey: ["task", variables.taskId],
      });
      queryClient.invalidateQueries({
        queryKey: ["tasks", variables.projectId],
      });
      queryClient.invalidateQueries({
        queryKey: ["notifications"],
      });
      queryClient.invalidateQueries({
        queryKey: ["projects"],
      });
      queryClient.invalidateQueries({ predicate: isPerTaskRelationQuery });
    },
  });
}
