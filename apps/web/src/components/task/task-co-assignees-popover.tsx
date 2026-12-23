import { useState } from "react";
import { useTranslation } from "react-i18next";
import { OptionMenu } from "@/components/common/option-menu/option-menu";
import type { OptionMenuItem } from "@/components/common/option-menu/option-menu-item";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useUpdateTaskCoAssignees } from "@/hooks/mutations/task/use-update-task-co-assignees";
import useGetProjectMembers from "@/hooks/queries/workspace-users/use-get-project-members";
import { useWorkspacePermission } from "@/hooks/use-workspace-permission";
import { getInitials } from "@/lib/get-initials";
import { toast } from "@/lib/toast";
import type Task from "@/types/task";

type TaskCoAssigneesPopoverProps = {
  task: Task;
  workspaceId: string;
  children: React.ReactNode;
};

export default function TaskCoAssigneesPopover({
  task,
  workspaceId,
  children,
}: TaskCoAssigneesPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { mutateAsync: updateCoAssignees, isPending } =
    useUpdateTaskCoAssignees();
  const { data: members = [] } = useGetProjectMembers({
    workspaceId,
    projectId: task.projectId,
  });
  const { canAssignTasks } = useWorkspacePermission();

  if (!canAssignTasks()) return <>{children}</>;

  const selectedIds = (task.coAssignees ?? []).map((person) => person.id);
  const options: OptionMenuItem[] = members
    .filter((member) => member.id !== task.userId)
    .map((member) => ({
      value: member.id,
      label: member.name || member.email || "",
      icon: (
        <Avatar className="size-4">
          <AvatarImage src={member.image ?? ""} alt="" />
          <AvatarFallback className="text-[8px]">
            {getInitials(member.name)}
          </AvatarFallback>
        </Avatar>
      ),
      selected: selectedIds.includes(member.id),
    }));

  const toggleMember = async (userId: string) => {
    if (isPending || !userId) return;
    const nextIds = selectedIds.includes(userId)
      ? selectedIds.filter((id) => id !== userId)
      : [...selectedIds, userId];
    try {
      await updateCoAssignees({
        taskId: task.id,
        projectId: task.projectId,
        userIds: nextIds,
      });
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t("tasks:coAssignees.updateError"),
      );
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <OptionMenu
          label={t("tasks:coAssignees.label")}
          placeholder={t("tasks:coAssignees.placeholder")}
          options={options}
          onSelect={(value) => void toggleMember(value)}
        />
      </PopoverContent>
    </Popover>
  );
}
