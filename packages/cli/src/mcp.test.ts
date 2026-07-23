import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  BoardService,
  type Config,
  createDb,
  DEFAULT_CONFIG,
  initializeSchema,
  TaskService,
} from "@kaban-board/core";
import { createMcpServer, mcpHelpers } from "./commands/mcp.js";

const TEST_DIR = "/tmp/kaban-mcp-test";
const DB_PATH = `${TEST_DIR}/.kaban/board.db`;
const CONFIG_PATH = `${TEST_DIR}/.kaban/config.json`;

const { getParam, errorResponse, jsonResponse } = mcpHelpers;

describe("MCP Parameter Helpers", () => {
  test("getParam returns primary when both provided", () => {
    const args = { id: "primary-id", taskId: "alias-id" };
    expect(getParam(args, "id", "taskId")).toBe("primary-id");
  });

  test("getParam returns alias when primary missing", () => {
    const args = { taskId: "alias-id" };
    expect(getParam(args, "id", "taskId")).toBe("alias-id");
  });

  test("getParam returns undefined when neither provided", () => {
    const args = { other: "value" };
    expect(getParam(args, "id", "taskId")).toBeUndefined();
  });

  test("getParam handles undefined args", () => {
    expect(getParam(undefined, "id", "taskId")).toBeUndefined();
  });

  test("getParam works for columnId/column alias", () => {
    expect(getParam({ column: "done" }, "columnId", "column")).toBe("done");
    expect(getParam({ columnId: "todo" }, "columnId", "column")).toBe("todo");
    expect(getParam({ columnId: "todo", column: "done" }, "columnId", "column")).toBe("todo");
  });

  test("getParam rejects non-string values (type safety)", () => {
    expect(getParam({ id: 123 }, "id", "taskId")).toBeUndefined();
    expect(getParam({ id: null }, "id", "taskId")).toBeUndefined();
    expect(getParam({ id: { nested: "obj" } }, "id", "taskId")).toBeUndefined();
    expect(getParam({ id: ["array"] }, "id", "taskId")).toBeUndefined();
  });

  test("getParam prefers valid string alias when primary is non-string", () => {
    expect(getParam({ id: 123, taskId: "valid-id" }, "id", "taskId")).toBe("valid-id");
    expect(getParam({ id: null, taskId: "valid-id" }, "id", "taskId")).toBe("valid-id");
  });

  test("getParam rejects empty/whitespace strings", () => {
    expect(getParam({ id: "" }, "id", "taskId")).toBeUndefined();
    expect(getParam({ id: "   " }, "id", "taskId")).toBeUndefined();
    expect(getParam({ id: "", taskId: "valid" }, "id", "taskId")).toBe("valid");
  });
});

describe("MCP Response Helpers", () => {
  test("errorResponse sets isError true", () => {
    const response = errorResponse("Something went wrong");
    expect(response.isError).toBe(true);
    expect(response.content[0].type).toBe("text");
    expect(JSON.parse(response.content[0].text)).toEqual({ error: "Something went wrong" });
  });

  test("jsonResponse does not set isError", () => {
    const response = jsonResponse({ success: true, data: "test" });
    expect(response.isError).toBeUndefined();
    expect(response.content[0].type).toBe("text");
    expect(JSON.parse(response.content[0].text)).toEqual({ success: true, data: "test" });
  });
});

describe("Bug Regression: taskId parameter should not be undefined", () => {
  // These tests verify the exact bug scenario from KABAN_BUG.md
  // Before the fix: using taskId would result in undefined being passed to database

  test("BUG FIX: taskId parameter is correctly extracted (was undefined before fix)", () => {
    // This simulates what happens when an AI agent passes taskId instead of id
    const argsFromAgent = { taskId: "01KF6RQHNHGYWSKJFAFN0TVNQX" };

    // OLD BEHAVIOR (broken): const id = (args as { id: string }).id; // = undefined
    // NEW BEHAVIOR (fixed): uses getParam helper
    const taskId = getParam(argsFromAgent as Record<string, unknown>, "id", "taskId");

    expect(taskId).toBe("01KF6RQHNHGYWSKJFAFN0TVNQX");
    expect(taskId).not.toBeUndefined(); // This would have failed before the fix
  });

  test("BUG FIX: column parameter is correctly extracted (was undefined before fix)", () => {
    // This simulates move_task with 'column' instead of 'columnId'
    const argsFromAgent = { taskId: "01KF6RQHNHGYWSKJFAFN0TVNQX", column: "done" };

    const columnId = getParam(argsFromAgent as Record<string, unknown>, "columnId", "column");

    expect(columnId).toBe("done");
    expect(columnId).not.toBeUndefined();
  });

  test("BUG FIX: should detect missing task ID and return error message", () => {
    // Simulates when neither id nor taskId is provided
    const emptyArgs = {};

    const taskId = getParam(emptyArgs as Record<string, unknown>, "id", "taskId");

    // The handler should check for undefined and return a helpful error
    expect(taskId).toBeUndefined();
    // In the actual handler: if (!taskId) return errorResponse("Task ID required (use 'id' or 'taskId')");
  });

  test("OLD BUG: extracting id directly from args with taskId fails", () => {
    // This demonstrates the exact bug pattern that was broken
    const argsFromAgent = { taskId: "01KF6RQHNHGYWSKJFAFN0TVNQX" };

    // OLD broken code pattern:
    const oldBrokenWay = (argsFromAgent as { id: string }).id;
    expect(oldBrokenWay).toBeUndefined(); // This is what caused "Task 'undefined' not found"

    // NEW fixed code pattern:
    const newFixedWay = getParam(argsFromAgent as Record<string, unknown>, "id", "taskId");
    expect(newFixedWay).toBe("01KF6RQHNHGYWSKJFAFN0TVNQX");
  });
});

describe("MCP Task Operations with Aliases", () => {
  let db: Awaited<ReturnType<typeof createDb>>;
  let boardService: BoardService;
  let taskService: TaskService;

  beforeEach(async () => {
    if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true });
    mkdirSync(`${TEST_DIR}/.kaban`, { recursive: true });

    const config: Config = {
      ...DEFAULT_CONFIG,
      board: { name: "Test Board" },
    };
    writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));

    db = await createDb(DB_PATH);
    await initializeSchema(db);
    boardService = new BoardService(db);
    await boardService.initializeBoard(config);
    taskService = new TaskService(db, boardService);
  });

  afterEach(() => {
    if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true });
  });

  test("task can be retrieved using id parameter", async () => {
    const created = await taskService.addTask({ title: "Test task" });
    const args = { id: created.id };
    const taskId = getParam(args as Record<string, unknown>, "id", "taskId");

    expect(taskId).toBe(created.id);
    const task = await taskService.getTask(taskId!);
    expect(task?.title).toBe("Test task");
  });

  test("task can be retrieved using taskId parameter (alias)", async () => {
    const created = await taskService.addTask({ title: "Test task" });
    const args = { taskId: created.id };
    const taskId = getParam(args as Record<string, unknown>, "id", "taskId");

    expect(taskId).toBe(created.id);
    const task = await taskService.getTask(taskId!);
    expect(task?.title).toBe("Test task");
  });

  test("task can be moved using columnId parameter", async () => {
    const created = await taskService.addTask({ title: "Test task", columnId: "todo" });
    const args = { id: created.id, columnId: "in_progress" };

    const taskId = getParam(args as Record<string, unknown>, "id", "taskId");
    const columnId = getParam(args as Record<string, unknown>, "columnId", "column");

    const moved = await taskService.moveTask(taskId!, columnId!);
    expect(moved.columnId).toBe("in_progress");
  });

  test("task can be moved using column parameter (alias)", async () => {
    const created = await taskService.addTask({ title: "Test task", columnId: "todo" });
    const args = { taskId: created.id, column: "in_progress" };

    const taskId = getParam(args as Record<string, unknown>, "id", "taskId");
    const columnId = getParam(args as Record<string, unknown>, "columnId", "column");

    const moved = await taskService.moveTask(taskId!, columnId!);
    expect(moved.columnId).toBe("in_progress");
  });

  test("task can be deleted using taskId parameter", async () => {
    const created = await taskService.addTask({ title: "To delete" });
    const args = { taskId: created.id };
    const taskId = getParam(args as Record<string, unknown>, "id", "taskId");

    await taskService.deleteTask(taskId!);
    const task = await taskService.getTask(created.id);
    expect(task).toBeNull();
  });

  test("task can be updated using taskId parameter", async () => {
    const created = await taskService.addTask({ title: "Original" });
    const args = { taskId: created.id, title: "Updated" };
    const taskId = getParam(args as Record<string, unknown>, "id", "taskId");

    const updated = await taskService.updateTask(taskId!, { title: "Updated" });
    expect(updated.title).toBe("Updated");
  });

  test("complete task works with partial id via taskId", async () => {
    const created = await taskService.addTask({ title: "To complete", columnId: "todo" });
    const partialId = created.id.slice(0, 8);
    const args = { taskId: partialId };
    const taskId = getParam(args as Record<string, unknown>, "id", "taskId");

    // Simulate the complete_task logic
    const tasks = await taskService.listTasks();
    const task = tasks.find((t) => t.id.startsWith(taskId!));
    expect(task).toBeDefined();

    const terminal = await boardService.getTerminalColumn();
    const completed = await taskService.moveTask(task!.id, terminal!.id);
    expect(completed.columnId).toBe("done");
    expect(completed.completedAt).not.toBeNull();
  });
});

describe("MCP audit-history tools (regression: db was unbound)", () => {
  // kaban_get_audit_history and kaban_get_task_history referenced a `db` that
  // was never in scope, so every call threw "ReferenceError: db is not defined"
  // (caught and surfaced as an error result). Drive the real server over an
  // in-memory transport to prove the handlers now execute and return data.
  const AUDIT_DIR = "/tmp/kaban-mcp-audit-test";
  const AUDIT_DB = `${AUDIT_DIR}/.kaban/board.db`;
  const AUDIT_CONFIG = `${AUDIT_DIR}/.kaban/config.json`;

  let client: Client;
  let taskId: string;

  function parseResult(result: { content: unknown; isError?: boolean }) {
    const content = result.content as Array<{ text: string }>;
    return JSON.parse(content[0].text);
  }

  beforeEach(async () => {
    if (existsSync(AUDIT_DIR)) rmSync(AUDIT_DIR, { recursive: true });
    mkdirSync(`${AUDIT_DIR}/.kaban`, { recursive: true });
    const config: Config = { ...DEFAULT_CONFIG, board: { name: "Audit Board" } };
    writeFileSync(AUDIT_CONFIG, JSON.stringify(config, null, 2));

    // Seed a board and generate audit rows (CREATE + UPDATE triggers).
    const db = await createDb(AUDIT_DB);
    await initializeSchema(db);
    const boardService = new BoardService(db);
    await boardService.initializeBoard(config);
    const taskService = new TaskService(db, boardService);
    const task = await taskService.addTask({ title: "audited task" });
    await taskService.updateTask(task.id, { title: "renamed" }, undefined, "tester");
    taskId = task.id;
    await db.$close();

    // Wire an in-memory MCP client to the real server.
    const server = createMcpServer(AUDIT_DIR);
    client = new Client({ name: "audit-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    if (existsSync(AUDIT_DIR)) rmSync(AUDIT_DIR, { recursive: true });
  });

  test("kaban_get_audit_history executes and returns entries", async () => {
    const result = await client.callTool({
      name: "kaban_get_audit_history",
      arguments: { objectType: "task" },
    });

    expect(result.isError).toBeFalsy();
    const payload = parseResult(result);
    expect(Array.isArray(payload.entries)).toBe(true);
    expect(payload.entries.length).toBeGreaterThan(0);
  });

  test("kaban_get_task_history executes and returns entries for the task", async () => {
    const result = await client.callTool({
      name: "kaban_get_task_history",
      arguments: { taskId },
    });

    expect(result.isError).toBeFalsy();
    const payload = parseResult(result);
    expect(payload.task.id).toBe(taskId);
    expect(Array.isArray(payload.entries)).toBe(true);
    expect(payload.entries.length).toBeGreaterThan(0);
  });
});
