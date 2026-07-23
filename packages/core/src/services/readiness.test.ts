import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { createDb, type DB, initializeSchema } from "../db/index.js";
import { DEFAULT_CONFIG } from "../types.js";
import { BoardService } from "./board.js";
import { isTaskReady } from "./readiness.js";
import { TaskService } from "./task.js";

describe("isTaskReady", () => {
  const terminal = new Set(["done"]);
  const noDeps = () => undefined;

  test("a task with no dependencies is ready", () => {
    expect(isTaskReady({ blockedReason: null, dependsOn: [] }, noDeps, terminal)).toBe(true);
  });

  test("a task whose dependencies are all in a terminal column is ready", () => {
    const columns = new Map([
      ["a", "done"],
      ["b", "done"],
    ]);
    expect(
      isTaskReady({ blockedReason: null, dependsOn: ["a", "b"] }, (id) => columns.get(id), terminal),
    ).toBe(true);
  });

  test("a task with an unfinished dependency is not ready", () => {
    const columns = new Map([
      ["a", "done"],
      ["b", "in_progress"],
    ]);
    expect(
      isTaskReady({ blockedReason: null, dependsOn: ["a", "b"] }, (id) => columns.get(id), terminal),
    ).toBe(false);
  });

  test("a blocked task is never ready", () => {
    expect(isTaskReady({ blockedReason: "waiting on API", dependsOn: [] }, noDeps, terminal)).toBe(
      false,
    );
  });

  test("a deleted dependency does not block readiness", () => {
    expect(isTaskReady({ blockedReason: null, dependsOn: ["gone"] }, noDeps, terminal)).toBe(true);
  });
});

describe("TaskService.filterReadyTasks", () => {
  const TEST_DIR = ".kaban-test-readiness";
  const TEST_DB = `${TEST_DIR}/board.db`;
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

  test("surfaces a task once its dependencies are complete (the reported bug)", async () => {
    const dependency = await taskService.addTask({ title: "dependency", columnId: "todo" });
    const dependent = await taskService.addTask({
      title: "dependent",
      columnId: "todo",
      dependsOn: [dependency.id],
    });

    // While the dependency is unfinished, the dependent task is not ready.
    let ready = await taskService.filterReadyTasks([dependent]);
    expect(ready).toHaveLength(0);

    // Once the dependency reaches a terminal column, the dependent becomes ready
    // — the old `dependsOn.length === 0` filter would never have surfaced it.
    await taskService.moveTask(dependency.id, "done");
    ready = await taskService.filterReadyTasks([dependent]);
    expect(ready.map((t) => t.id)).toEqual([dependent.id]);
  });
});
