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
