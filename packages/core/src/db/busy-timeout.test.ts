import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { BoardService } from "../services/board.js";
import { DEFAULT_CONFIG } from "../types.js";
import { createDb, type DB, initializeSchema } from "./index.js";

const TEST_DIR = ".kaban-test-busy-timeout";
const TEST_DB = `${TEST_DIR}/board.db`;
const HOLDER = `${TEST_DIR}/holder.mjs`;

// A standalone holder process. It opens its own connection, grabs the write
// lock with BEGIN IMMEDIATE, signals "LOCKED", holds for `holdMs`, then commits.
// It must live in a *separate* process: bun:sqlite is synchronous, so a second
// writer on the main thread blocks that thread while it waits for the lock —
// an in-process holder could never run its COMMIT to release it.
const HOLDER_SCRIPT = `import { Database } from "bun:sqlite";
const dbPath = process.argv[2];
const holdMs = Number(process.argv[3]);
const db = new Database(dbPath);
db.run("PRAGMA busy_timeout = 5000");
db.run("BEGIN IMMEDIATE");
db.run("UPDATE boards SET updated_at = updated_at + 1");
console.log("LOCKED");
await Bun.sleep(holdMs);
db.run("COMMIT");
db.close();
`;

async function waitForLine(proc: { stdout: ReadableStream<Uint8Array> }, needle: string) {
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (!buffer.includes(needle)) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value);
  }
  reader.releaseLock();
}

describe("busy_timeout", () => {
  let db: DB;

  beforeEach(async () => {
    if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true });
    mkdirSync(TEST_DIR, { recursive: true });
    db = await createDb(TEST_DB);
    await initializeSchema(db);
    await new BoardService(db).initializeBoard(DEFAULT_CONFIG);
    writeFileSync(HOLDER, HOLDER_SCRIPT);
  });

  afterEach(async () => {
    await db.$close();
    if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true });
  });

  test("is configured on connections opened via createDb", () => {
    const client = db.$client as unknown as {
      query: (sql: string) => { get: () => { timeout: number } };
    };
    const row = client.query("PRAGMA busy_timeout").get();
    expect(row.timeout).toBe(5000);
  });

  test("a second writer waits for the lock instead of failing immediately", async () => {
    const holdMs = 400;
    const proc = Bun.spawn(["bun", HOLDER, TEST_DB, String(holdMs)], { stdout: "pipe" });
    // Only proceed once the holder actually owns the write lock.
    await waitForLine(proc, "LOCKED");

    // A second connection opened via createDb picks up the fix's busy_timeout.
    // Its write must block until the holder commits, then succeed — the old
    // behaviour was an immediate "database is locked" throw (elapsed ~0ms).
    const writer = await createDb(TEST_DB, { migrate: false });
    const writerClient = writer.$client as unknown as { run: (sql: string) => unknown };

    const start = performance.now();
    let error: unknown = null;
    try {
      writerClient.run("UPDATE boards SET updated_at = updated_at + 1");
    } catch (e) {
      error = e;
    }
    const elapsed = performance.now() - start;

    await writer.$close();
    await proc.exited;

    expect(error).toBeNull();
    // It waited for the ~400ms hold rather than throwing immediately.
    expect(elapsed).toBeGreaterThan(holdMs / 2);
  });
});
