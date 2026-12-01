import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("server assigns doudou, resumes across requests and persists one grade per question", async (t) => {
  const { createCibaServer } = await import("../scripts/ciba-server.mjs");
  const folder = await mkdtemp(join(tmpdir(), "ciba-sqlite-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const connect = async () => {
    const server = createCibaServer({
      databasePath: join(folder, "progress.sqlite"),
      contentRoot: "public",
      origin: "https://practice.example",
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/ciba/`;
    return { server, base };
  };
  let { server, base } = await connect();
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = async (action, body, origin) => {
    const response = await fetch(
      base + action,
      body && {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(origin && { Origin: origin }),
        },
        body: JSON.stringify(body),
      },
    );
    return [response.status, await response.json()];
  };
  const scope = { level: "grade7-term1", scope: "review" };
  assert.equal(
    (await request("start", scope, "https://other.example"))[0],
    403,
  );
  const [status, account] = await request("status");
  assert.equal(status, 200);
  assert.equal(account.user, "doudou");

  const [removed, error] = await request("import", {
    batches: [],
    progress: [],
  });
  assert.equal(removed, 404);
  assert.equal(error.code, "not_found");
  assert.equal(Object.hasOwn(account, "canImport"), false);
  const [rejected] = await request("start", { ...scope, user: "another" });
  assert.equal(rejected, 400);
  const [initialStatus, initial] = await request("start", scope);
  assert.equal(initialStatus, 200);
  assert.equal(initial.questions.length, 20);
  const question = initial.questions[0];
  const body = {
    ...scope,
    day: initial.day,
    round: initial.round,
    entryId: question.entryId,
    choice: question.correctIndex,
  };
  const responses = await Promise.all([
    request("answer", body),
    request("answer", body),
  ]);
  assert.deepEqual(responses[0], responses[1]);
  assert.equal(responses[0][0], 200);
  assert.equal(responses[0][1].answers.length, 1);
  assert.equal(responses[0][1].answers[0].correct, true);
  await new Promise((resolve) => server.close(resolve));
  ({ server, base } = await connect());
  assert.deepEqual(await request("start", scope), responses[0]);
  const next = await Promise.all(
    [1, 2].map(() =>
      request("next", { ...scope, day: initial.day, round: initial.round }),
    ),
  );
  assert.deepEqual(next[0], next[1]);
  assert.equal(next[0][1].round, 1);
  assert.deepEqual(next[0][1].answers, []);
  assert.equal((await request("answer", body))[0], 409);
});

test("service starts through a release symlink", async (t) => {
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const { symlink } = await import("node:fs/promises");
  const folder = await mkdtemp(join(tmpdir(), "ciba-service-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await symlink(join(process.cwd(), "scripts"), join(folder, "current"));
  const processUnderTest = spawn(
    process.execPath,
    [join(folder, "current", "ciba-server.mjs")],
    {
      env: {
        ...process.env,
        CIBA_DB: join(folder, "service.sqlite"),
        CIBA_PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const exited = once(processUnderTest, "exit");
  t.after(async () => {
    if (
      processUnderTest.exitCode === null &&
      processUnderTest.signalCode === null
    ) {
      processUnderTest.kill("SIGTERM");
      await exited;
    }
  });
  const line = await Promise.race([
    once(processUnderTest.stdout, "data").then(([buffer]) => buffer.toString()),
    exited.then(([code]) => {
      throw new Error(`Server exited early: ${code}`);
    }),
  ]);
  const port = line.match(/127\.0\.0\.1:(\d+)/)?.[1];
  assert.ok(Number(port) > 0);
  const response = await fetch(`http://127.0.0.1:${port}/api/ciba/status`);
  assert.equal((await response.json()).user, "doudou");
});

test("sentence cloze reveals feedback after submission and saves the first answer", async (t) => {
  const { createCibaServer } = await import("../scripts/ciba-server.mjs");
  const server = createCibaServer({
    databasePath: ":memory:",
    contentRoot: "public",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const scope = { level: "grade7-term1", scope: "cloze/u01" };
  const request = async (action, body = scope) => {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/ciba/${action}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return { status: response.status, data: await response.json() };
  };

  const { status, data: initial } = await request("start");
  assert.equal(status, 200);
  assert.equal(initial.questions.length, 8);
  for (const question of initial.questions) {
    assert.deepEqual(Object.keys(question).sort(), ["entryId", "prompt"]);
    assert.match(question.prompt, /___/);
  }
  const submit = { ...scope, day: initial.day, round: initial.round };
  assert.equal(
    (
      await request("answer", {
        ...submit,
        entryId: initial.questions[1].entryId,
        text: "polite",
      })
    ).status,
    400,
  );
  assert.equal((await request("next", submit)).status, 400);
  const first = { ...submit, entryId: initial.questions[0].entryId };
  assert.equal((await request("answer", { ...first, choice: 0 })).status, 400);
  const result = await request("answer", { ...first, text: " FACT " });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.answers, [
    { entryId: first.entryId, text: "FACT", correct: true },
  ]);
  assert.equal(result.data.questions[0].answer, "fact");
  assert.match(result.data.questions[0].translation, /事实上/);
  assert.match(result.data.questions[0].source.label, /第 45 题/);
  assert.deepEqual(result.data.questions[1], initial.questions[1]);
  assert.deepEqual(
    await request("answer", { ...first, text: "point" }),
    result,
  );
  assert.deepEqual(await request("start"), result);

  const wrong = await request("answer", {
    ...submit,
    entryId: initial.questions[1].entryId,
    text: "timetable",
  });
  assert.equal(wrong.data.answers[1].correct, false);
  assert.equal(wrong.data.questions[1].answer, "polite");
  const daily = await request("start", { ...scope, scope: "u01" });
  assert.equal(daily.status, 200);
  assert.equal(daily.data.questions.length, 5);
  assert.deepEqual(daily.data.answers, []);
  assert.equal(
    (await request("start", { ...scope, scope: "cloze/u02" })).status,
    400,
  );
});

test("unit vocabulary reset clears only the selected unit and fences its stale requests", async (t) => {
  const { createCibaServer } = await import("../scripts/ciba-server.mjs");
  const { DatabaseSync } = await import("node:sqlite");
  const folder = await mkdtemp(join(tmpdir(), "ciba-reset-"));
  const databasePath = join(folder, "practice.sqlite");
  const origin = "https://practice.example";
  let server;
  async function startServer() {
    server = createCibaServer({ databasePath, contentRoot: "public", origin });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  }
  await startServer();
  const database = new DatabaseSync(databasePath);
  t.after(async () => {
    database.close();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  });
  const request = async (action, body, requestOrigin = origin) => {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/ciba/${action}`,
      {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", Origin: requestOrigin },
        body: body && JSON.stringify(body),
      },
    );
    return { status: response.status, data: await response.json() };
  };
  const level = "grade7-term1";
  const unit = { level, scope: "u01" };
  const otherUnit = { level, scope: "u02" };
  const review = { level, scope: "review" };
  const cloze = { level, scope: "cloze/u01" };
  const reset = (body, requestOrigin) =>
    request(`reset-vocabulary/${level}/${unit.scope}`, body, requestOrigin);
  assert.deepEqual(await reset(), { status: 200, data: { resetRound: 0 } });
  for (const [path, status] of [
    ["reset-vocabulary", 404],
    [`reset-vocabulary/${level}/review`, 404],
    [`reset-vocabulary/${level}/cloze/u01`, 404],
    [`reset-vocabulary/${level}/u99`, 400],
  ]) {
    assert.equal((await request(path, { resetRound: 0 })).status, status);
  }
  function firstAnswer(route, { day, round, questions: [question] }) {
    const answer =
      route === cloze ? { text: "fact" } : { choice: question.correctIndex };
    return { ...route, day, round, entryId: question.entryId, ...answer };
  }
  const oldAnswers = new Map();
  for (const route of [unit, otherUnit, review, cloze]) {
    const { status, data: batch } = await request("start", route);
    assert.equal(status, 200);
    const answer = firstAnswer(route, batch);
    const saved = await request("answer", answer);
    assert.equal(saved.status, 200);
    assert.equal(saved.data.answers[0].correct, true);
    oldAnswers.set(route.scope, { answer, saved });
  }

  const prior = oldAnswers.get(unit.scope);
  const earlier = { ...prior.saved.data, day: "2025-01-01", round: 17 };
  const seedBatch = database.prepare(
    "INSERT INTO ciba_batches VALUES (?, ?, ?, ?, ?, ?)",
  );
  const seedProgress = database.prepare(
    "INSERT INTO ciba_progress VALUES (?, ?, ?, ?)",
  );
  for (const [user, year, round] of [
    ["doudou", level, earlier.round],
    ["another-learner", level, 99],
    ["doudou", "grade7-term2", 99],
  ]) {
    seedBatch.run(
      user,
      year,
      unit.scope,
      earlier.day,
      round,
      JSON.stringify({ ...earlier, round }),
    );
    if (user !== "doudou" || year !== level)
      seedProgress.run(user, year, unit.scope, "{}");
  }
  const exactUnit = ["doudou", level, unit.scope];
  const condition = "user_id=? AND level=? AND scope=?";
  const tables = ["ciba_batches", "ciba_progress"];
  const retained = tables.map((table) =>
    database
      .prepare(
        `SELECT * FROM ${table} WHERE NOT (${condition}) ORDER BY user_id, level, scope`,
      )
      .all(...exactUnit),
  );
  assert.equal(
    (await reset({ resetRound: 0 }, "https://elsewhere.example")).status,
    403,
  );
  assert.equal(
    (await reset({ resetRound: 0, user: "another-learner" })).status,
    400,
  );
  assert.equal((await reset({ resetRound: 1 })).status, 400);
  assert.deepEqual(await request("start", unit), prior.saved);

  const replies = await Promise.all([
    reset({ resetRound: 0 }),
    reset({ resetRound: 0 }),
  ]);
  const replay = { status: 200, data: { resetRound: 18, applied: false } };
  assert.deepEqual(
    replies.find(({ data }) => data.applied),
    {
      status: 200,
      data: { resetRound: 18, applied: true },
    },
  );
  assert.deepEqual(
    replies.find(({ data }) => !data.applied),
    replay,
  );
  for (const [index, table] of tables.entries()) {
    assert.deepEqual(
      database
        .prepare(`SELECT * FROM ${table} ORDER BY user_id, level, scope`)
        .all(),
      retained[index],
    );
  }
  const old = prior.answer;
  assert.equal((await request("answer", old)).data.code, "practice_reset");
  assert.equal(
    (await request("next", { ...unit, day: old.day, round: old.round })).data
      .code,
    "practice_reset",
  );
  for (const route of [otherUnit, review, cloze]) {
    const { answer, saved } = oldAnswers.get(route.scope);
    assert.deepEqual(await request("start", route), saved);
    assert.deepEqual(await request("answer", answer), saved);
  }

  await new Promise((resolve) => server.close(resolve));
  await startServer();
  const { data: fresh } = await request("start", unit);
  assert.equal(fresh.round, 18);
  assert.equal(fresh.questions.length, 5);
  assert.deepEqual(fresh.answers, []);
  assert.deepEqual(
    await request("start", review),
    oldAnswers.get(review.scope).saved,
  );
  assert.equal((await request("answer", old)).status, 409);
  const savedAfterReset = await request("answer", firstAnswer(unit, fresh));
  assert.equal(savedAfterReset.data.answers.length, 1);
  assert.deepEqual(await reset({ resetRound: 0 }), replay);
  assert.deepEqual(await request("start", unit), savedAfterReset);
});
