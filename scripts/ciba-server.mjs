import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  cibaClozeFile,
  cibaReviewEntries,
  cibaReviewLevel,
  cibaUnitFile,
  validateCibaCatalog,
  validateCibaCloze,
  validateCibaUnit,
} from "../src/ciba-data.js";
import { practiceDay } from "../src/ciba-practice.js";
import {
  CibaPracticeError,
  drawCibaBatch,
  gradeCibaBatch,
  gradeCibaCloze,
  requireCibaBatch,
  visibleCibaCloze,
} from "../src/ciba-session.js";

const defaultUser = "doudou";
const unitResetPath = /^\/api\/ciba\/reset-vocabulary\/([^/]+)\/(u\d{2,3})$/;
const practiceScopeKey = "user_id=? AND level=? AND scope=?";
const badRequest = (message) =>
  new CibaPracticeError("invalid_request", message);

function contentScope(root, levelId, scope, cloze) {
  // Resolve the release once so a concurrent static deployment cannot mix snapshots.
  const folder = join(realpathSync(root), "ciba");
  const read = (name) => JSON.parse(readFileSync(join(folder, name), "utf8"));
  const { levels } = validateCibaCatalog(read("catalog.json"));
  const level = levels.find(({ id }) => id === levelId);
  const unitId = cloze ? scope.slice("cloze/".length) : scope;
  const unit = level?.units.find(({ id }) => id === unitId);
  const load = (reference) =>
    validateCibaUnit(
      read(cibaUnitFile(levelId, reference)),
      levelId,
      reference,
    );
  if (cloze) {
    if (!unit?.cloze) throw badRequest("本单元暂无看句填空题。");
    return validateCibaCloze(
      read(cibaClozeFile(levelId, unit)),
      load(unit).entries,
    );
  }
  if (unit) return load(unit).entries;
  if (level?.id === cibaReviewLevel && scope === "review")
    return cibaReviewEntries(level.units.map(load));
  throw badRequest("未找到该年级学期的练习范围。");
}

function validDay(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(+date) && date.toISOString().slice(0, 10) === day;
}

function validRound(round) {
  return Number.isSafeInteger(round) && round >= 0;
}

function exactFields(input, keys) {
  return (
    input !== null &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    Object.keys(input).length === keys.length &&
    keys.every((key) => Object.hasOwn(input, key))
  );
}

function openDatabase(path) {
  const database = new DatabaseSync(path);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS ciba_batches (
      user_id TEXT NOT NULL, level TEXT NOT NULL, scope TEXT NOT NULL,
      day TEXT NOT NULL, round INTEGER NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (user_id, level, scope, day, round)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS ciba_progress (
      user_id TEXT NOT NULL, level TEXT NOT NULL, scope TEXT NOT NULL,
      payload TEXT NOT NULL, PRIMARY KEY (user_id, level, scope)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS ciba_unit_reset (
      user_id TEXT NOT NULL, level TEXT NOT NULL, scope TEXT NOT NULL,
      round_floor INTEGER NOT NULL, PRIMARY KEY (user_id, level, scope)
    ) WITHOUT ROWID;
  `);
  return database;
}

function runTransaction(database, apply) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = apply();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

async function readBody(request) {
  const limit = 4096;
  if (request.headers["content-type"]?.split(";", 1)[0] !== "application/json")
    throw badRequest("请求必须为 JSON。");
  if (Number(request.headers["content-length"]) > limit)
    throw new CibaPracticeError("too_large", "练习请求过大。");
  const buffers = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit)
      throw new CibaPracticeError("too_large", "练习请求过大。");
    buffers.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(buffers).toString("utf8"));
  } catch {
    throw badRequest("练习请求的 JSON 格式无效。");
  }
}

function send(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(body));
}

const errorStatus = {
  invalid_request: 400,
  invalid_answer: 400,
  forbidden_origin: 403,
  missing_batch: 409,
  day_changed: 409,
  batch_changed: 409,
  practice_reset: 409,
  too_large: 413,
};

/** Serve the application API. In production the gateway grants access before requests reach loopback. */
export function createCibaServer({ databasePath, contentRoot, origin }) {
  const database = openDatabase(databasePath);
  const readBatch = database.prepare(
    "SELECT payload FROM ciba_batches WHERE user_id=? AND level=? AND scope=? AND day=? ORDER BY round DESC LIMIT 1",
  );
  const readProgress = database.prepare(
    "SELECT payload FROM ciba_progress WHERE user_id=? AND level=? AND scope=?",
  );
  const writeBatch = database.prepare(
    "INSERT OR REPLACE INTO ciba_batches VALUES (?, ?, ?, ?, ?, ?)",
  );
  const writeProgress = database.prepare(
    "INSERT OR REPLACE INTO ciba_progress VALUES (?, ?, ?, ?)",
  );
  const readReset = database.prepare(
    `SELECT round_floor FROM ciba_unit_reset WHERE ${practiceScopeKey}`,
  );
  const resetRoundOf = (key) => readReset.get(...key)?.round_floor ?? 0;
  const saveReset = database.prepare(
    "INSERT OR REPLACE INTO ciba_unit_reset VALUES (?, ?, ?, ?)",
  );
  const readMaxRound = database.prepare(
    `SELECT MAX(round) AS latest FROM ciba_batches WHERE ${practiceScopeKey}`,
  );
  const clearBatches = database.prepare(
    `DELETE FROM ciba_batches WHERE ${practiceScopeKey}`,
  );
  const clearProgress = database.prepare(
    `DELETE FROM ciba_progress WHERE ${practiceScopeKey}`,
  );
  const server = createServer(async (request, response) => {
    const action = request.url;
    // A future login must supply this identity from the verified server session.
    const user = defaultUser;
    const resetMatch = unitResetPath.exec(action);
    const resetKey = resetMatch && [user, resetMatch[1], resetMatch[2]];
    try {
      if (request.method === "GET" && action === "/api/ciba/status") {
        const ready = join(realpathSync(contentRoot), ".release-complete");
        const version = existsSync(ready)
          ? readFileSync(ready, "utf8").trim()
          : null;
        send(response, 200, { user, contentRelease: version });
        return;
      }
      if (request.method === "GET" && resetKey) {
        contentScope(contentRoot, resetKey[1], resetKey[2], false);
        send(response, 200, { resetRound: resetRoundOf(resetKey) });
        return;
      }
      const operation = resetKey
        ? ["resetRound"]
        : {
            "/api/ciba/start": ["level", "scope"],
            "/api/ciba/next": ["level", "scope", "day", "round"],
            "/api/ciba/answer": ["level", "scope", "day", "round", "entryId"],
          }[action];
      if (request.method !== "POST" || !operation) {
        send(response, 404, { code: "not_found", message: "未找到练习接口。" });
        return;
      }
      const requestOrigin = request.headers.origin;
      if (
        request.headers["sec-fetch-site"] === "cross-site" ||
        (requestOrigin &&
          (origin
            ? requestOrigin !== origin
            : ![
                `http://${request.headers.host}`,
                `https://${request.headers.host}`,
              ].includes(requestOrigin)))
      )
        throw new CibaPracticeError(
          "forbidden_origin",
          "请从本站打开词霸练习。",
        );

      const body = await readBody(request);
      const cloze =
        typeof body?.scope === "string" && body.scope.startsWith("cloze/");
      const answering = action === "/api/ciba/answer";
      const fields = answering
        ? [...operation, cloze ? "text" : "choice"]
        : operation;
      if (!exactFields(body, fields)) throw badRequest("练习请求字段无效。");
      if (resetKey) {
        if (!validRound(body.resetRound))
          throw badRequest("清空确认标识无效。");
        contentScope(contentRoot, resetKey[1], resetKey[2], false);
        const result = runTransaction(database, () => {
          const current = resetRoundOf(resetKey);
          if (body.resetRound < current)
            return { resetRound: current, applied: false };
          if (body.resetRound !== current)
            throw badRequest("清空确认标识无效。");
          const floor =
            Math.max(current, readMaxRound.get(...resetKey).latest ?? 0) + 1;
          saveReset.run(...resetKey, floor);
          clearBatches.run(...resetKey);
          clearProgress.run(...resetKey);
          return { resetRound: floor, applied: true };
        });
        send(response, 200, result);
        return;
      }
      if (cloze && action === "/api/ciba/next")
        throw badRequest("看句填空每天练习一轮。");

      const { level, scope, day, round } = body;
      const entries = contentScope(contentRoot, level, scope, cloze);
      const today = practiceDay();
      const starting = action === "/api/ciba/start";
      if (!starting && (!validDay(day) || !validRound(round)))
        throw badRequest("练习批次标识无效。");
      const key = [user, level, scope];
      const batch = runTransaction(database, () => {
        const floor = cloze || scope === "review" ? 0 : resetRoundOf(key);
        if (!starting && round < floor)
          throw new CibaPracticeError(
            "practice_reset",
            "本单元背单词记录已清空，请重新进入练习。",
          );
        const loaded = readBatch.get(...key, starting ? today : day);
        const active = loaded && JSON.parse(loaded.payload);
        if (starting && active) return active;
        if (!starting) requireCibaBatch(active, day, today);
        if (cloze) {
          const current = active ?? {
            day: today,
            round: 0,
            questions: entries,
            answers: [],
          };
          if (starting || gradeCibaCloze(current, body))
            writeBatch.run(
              ...key,
              today,
              current.round,
              JSON.stringify(current),
            );
          return current;
        }
        if (action === "/api/ciba/next" && active.round !== round)
          return active;
        const progress = JSON.parse(readProgress.get(...key)?.payload ?? "{}");
        if (answering) {
          if (gradeCibaBatch(active, progress, body)) {
            writeBatch.run(...key, today, active.round, JSON.stringify(active));
            writeProgress.run(...key, JSON.stringify(progress));
          }
          return active;
        }
        if (!entries.length) throw badRequest("暂无可练习的词汇。");
        const newBatch = drawCibaBatch(today, scope, entries, progress, active);
        if (!active) newBatch.round = floor;
        writeBatch.run(...key, today, newBatch.round, JSON.stringify(newBatch));
        return newBatch;
      });
      send(response, 200, cloze ? visibleCibaCloze(batch) : batch);
    } catch (error) {
      if (error instanceof CibaPracticeError) {
        send(response, errorStatus[error.code], {
          code: error.code,
          message: error.message,
        });
      } else {
        console.error("Ciba request failed:", error);
        send(response, 503, {
          code: "unavailable",
          message: "服务器暂时无法保存练习，请重试。",
        });
      }
    }
  });
  server.on("close", () => database.close());
  return server;
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const databasePath = resolve(process.env.CIBA_DB ?? ".data/ciba.sqlite");
  const contentRoot = resolve(process.env.CIBA_CONTENT_ROOT ?? "public");
  const port = Number(process.env.CIBA_PORT ?? 18769);
  process.umask(0o077);
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const server = createCibaServer({
    databasePath,
    contentRoot,
    origin: process.env.CIBA_ORIGIN,
  });
  server.listen(port, "127.0.0.1", () =>
    console.log(`Ciba API listening on 127.0.0.1:${server.address().port}`),
  );
  process.on("SIGTERM", () => server.close());
}
