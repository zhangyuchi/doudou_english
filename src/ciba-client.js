import {
  nextCibaBatch,
  openCibaStore,
  startCibaPractice,
  submitCibaAnswer,
} from "./ciba-store.js";
import { CibaPracticeError } from "./ciba-session.js";

// Browser fixtures use the legacy store before exercising the real service separately.
const cibaFixtureMode =
  import.meta.env.DEV && import.meta.env.VITE_CIBA_BROWSER_TEST === "1";
let fixtureDatabase;

async function request(action, body) {
  let response;
  try {
    response = await fetch(new URL(`api/ciba/${action}`, document.baseURI), {
      cache: "no-store",
      redirect: "manual",
      ...(body !== undefined && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
  } catch {
    throw new Error("暂时无法连接练习服务器，请重试。");
  }
  if (response.type === "opaqueredirect" || response.status === 401)
    throw new Error("请登录站点后继续练习。");
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error("练习服务器暂时不可用，请重试。");
  const data = await response.json();
  if (!response.ok) throw new CibaPracticeError(data.code, data.message);
  return data;
}

/** Use the server-assigned identity for every batch request. */
export function cibaSession([level, scope], entries) {
  const key = [level, scope];
  const route = { level, scope };
  const roundOf = ({ day, round = 0 }) => ({ day, round });
  if (cibaFixtureMode) {
    const database = () => (fixtureDatabase ??= openCibaStore());
    return {
      start: async () => startCibaPractice(await database(), key, entries),
      next: async (batch) =>
        nextCibaBatch(await database(), key, entries, batch),
      answer: async (batch, entryId, choice) =>
        submitCibaAnswer(
          await database(),
          key,
          batch.day,
          entryId,
          choice,
          batch.round,
        ),
    };
  }
  return {
    start: () => request("start", route),
    next: (batch) => request("next", { ...route, ...roundOf(batch) }),
    answer: (batch, entryId, choice) =>
      request("answer", { ...route, ...roundOf(batch), entryId, choice }),
  };
}

export function cibaClozeSession(level, unit) {
  const route = { level, scope: `cloze/${unit}` };
  return {
    start: () => request("start", route),
    answer: ({ day, round }, entryId, text) =>
      request("answer", { ...route, day, round, entryId, text }),
  };
}

export function cibaUnitReset(level, unit) {
  const action = `reset-vocabulary/${level}/${unit}`;
  return {
    async currentRound() {
      const { resetRound } = await request(action);
      if (!Number.isSafeInteger(resetRound) || resetRound < 0)
        throw new Error("暂时无法确认练习状态，请重试。");
      return resetRound;
    },
    clear: (resetRound) => request(action, { resetRound }),
  };
}
