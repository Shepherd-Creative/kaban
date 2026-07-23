import type { Task } from "../types.js";

/**
 * Whether a task is ready to be worked on.
 *
 * A task is ready when it is not explicitly blocked and every one of its
 * dependencies has reached a terminal column. This deliberately treats a task
 * with all-complete dependencies the same as a task with no dependencies at
 * all — the previous `dependsOn.length === 0` check hid the former, so a task
 * whose prerequisites were finished was never surfaced as actionable.
 *
 * A dependency that no longer exists is treated as satisfied (a deleted
 * prerequisite cannot block), matching TaskService.validateDependencies.
 *
 * @param task               candidate task (only blockedReason + dependsOn are read)
 * @param dependencyColumnId resolves a dependency id to its current column id,
 *                           or undefined when that task no longer exists
 * @param terminalColumnIds  ids of columns marked terminal (e.g. "done")
 */
export function isTaskReady(
  task: Pick<Task, "blockedReason" | "dependsOn">,
  dependencyColumnId: (dependencyId: string) => string | undefined,
  terminalColumnIds: ReadonlySet<string>,
): boolean {
  if (task.blockedReason) return false;

  for (const dependencyId of task.dependsOn) {
    const columnId = dependencyColumnId(dependencyId);
    if (columnId !== undefined && !terminalColumnIds.has(columnId)) {
      return false;
    }
  }

  return true;
}
