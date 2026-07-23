-- Enforce uniqueness of board_task_id so the short IDs shown to users can never
-- collide. Together with the atomic allocation in TaskService.addTask this makes
-- duplicate short IDs from concurrent task creation impossible rather than merely
-- unlikely.
--
-- board_task_id is allocated per board via boards.max_board_task_id. Kaban is
-- single-board-per-database (tasks carry no board reference of their own), so a
-- global unique index is the correct scope here. Rows that predate migration
-- 0004 may still have a NULL board_task_id; those are excluded from the index
-- (SQLite already treats NULLs as distinct, and the partial predicate makes the
-- intent explicit).
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_board_task_id_unique
  ON tasks (board_task_id)
  WHERE board_task_id IS NOT NULL;
