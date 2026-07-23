import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { createDb, type DB, initializeSchema } from "../db/index.js";
import { DEFAULT_CONFIG } from "../types.js";
import { BoardService } from "./board.js";
import { TaskService } from "./task.js";

const TEST_DIR = ".kaban-test-task-concurrency";
const TEST_DB = `${TEST_DIR}/board.db`;

describe("short-id allocation under concurrency", () => {
  let db: DB;
  let taskService: TaskService;

  beforeEach(async () => {
    if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true });
    db = await createDb(TEST_DB);
    await initializeSchema(db);
    const boardService = new BoardService(db);
    await boardService.initializeBoard(DEFAULT_CONFIG);
    taskService = new TaskService(db, boardService);
  });

  afterEach(async () => {
    await db.$close();
    if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true });
  });

  test("concurrent addTask calls mint distinct, sequential short IDs", async () => {
    const n = 25;
    // Fire the creates concurrently. Because addTask's DB calls interleave at
    // await points, the old increment-then-read-back allocation handed the same
    // board_task_id to many of them; atomic allocation gives each its own.
    const created = await Promise.all(
      Array.from({ length: n }, (_, i) => taskService.addTask({ title: `task-${i}` })),
    );

    const ids = created.map((t) => t.boardTaskId ?? -1).sort((a, b) => a - b);

    expect(new Set(ids).size).toBe(n); // all distinct — no duplicates
    expect(ids).toEqual(Array.from({ length: n }, (_, i) => i + 1)); // contiguous 1..n
  });

  test("the board_task_id unique index rejects a duplicate short ID", async () => {
    const first = await taskService.addTask({ title: "first" });

    // Defence in depth: even a hand-rolled INSERT that reuses a short ID must be
    // rejected by the migration 0008 unique index, not silently accepted.
    const client = db.$client as unknown as { run: (sql: string) => unknown };
    expect(() =>
      client.run(
        `INSERT INTO tasks (id, board_task_id, title, column_id, position, created_by,
           depends_on, files, labels, version, created_at, updated_at, archived)
         VALUES ('DUP0000000000000000000000', ${first.boardTaskId}, 'dup', 'todo', 99,
           'user', '[]', '[]', '[]', 1, 1, 1, 0)`,
      ),
    ).toThrow(/UNIQUE constraint failed/);
  });
});
