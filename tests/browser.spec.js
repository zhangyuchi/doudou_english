import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { makeSource } from "../src/import.js";
import { defaultSnapshot } from "../src/storage.js";
import { mergeGlossary } from "../src/glossary.js";
import { builtinSource } from "../src/words.js";

// Private files on the developer's machine must not change test fixtures.
test.beforeEach(async ({ page }) => {
  await page.route("**/audio/aliyun/**", (route) =>
    route.fulfill({ status: 404 }),
  );
});

test("students choose a word list before entering practice", async ({
  page,
}) => {
  await page.route("**/ciba/catalog.json", (route) =>
    route.fulfill({ status: 404 }),
  );
  const chooser = page.getByRole("heading", { name: "选择词表" });
  const practice = page.getByRole("region", { name: "练习区" });
  await page.goto("/");
  await expect(chooser).toBeVisible();
  await expect(practice).toBeHidden();

  const snapshot = defaultSnapshot(builtinSource);
  snapshot.mistakes = [builtinSource.groups[0].items[0].id];
  await page.evaluate((saved) => {
    localStorage.setItem("ipad-dictation:v1", JSON.stringify(saved));
  }, snapshot);

  await page.getByRole("link", { name: /^词霸/ }).click();
  await expect(page.getByRole("heading", { name: "词霸" })).toBeVisible();
  await expect(page.getByRole("main").getByText("暂无词条")).toBeVisible();
  await expect(practice).toBeHidden();
  await page.goBack();
  await expect(chooser).toBeVisible();

  await page.getByRole("link", { name: /^外研社七年级英语/ }).click();
  await expect(practice).toBeVisible();
  await expect(page.locator("#group-list button")).toHaveCount(11);
  await expect(page.locator("#mistakes-count")).toHaveText("1");
  await page.getByRole("link", { name: "返回词表选择" }).click();
  await expect(chooser).toBeVisible();
  await expect(practice).toBeHidden();
});

test("opening practice shows progress while word-list assets are pending", async ({
  page,
}) => {
  let releaseManifest;
  const pendingManifest = new Promise((resolve) => {
    releaseManifest = resolve;
  });
  await page.route("**/audio/aliyun/manifest.json", async (route) => {
    await pendingManifest;
    await route.fulfill({ status: 404 });
  });

  try {
    await page.goto("/?list=fltrp", { waitUntil: "commit" });
    await expect(
      page.getByText("正在打开词表…", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "返回词表选择" }),
    ).toBeVisible();
  } finally {
    releaseManifest();
  }
  await expect(page.getByRole("region", { name: "练习区" })).toBeVisible();
});

test("词霸 sentence cloze shows only English before submission and resumes after reload", async ({
  page,
}) => {
  const { createCibaServer } = await import("../scripts/ciba-server.mjs");
  const { createServer: createViteServer } = await import("vite");
  const server = createCibaServer({
    databasePath: ":memory:",
    contentRoot: "public",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const oldPort = process.env.CIBA_PORT;
  let web;
  try {
    process.env.CIBA_PORT = String(server.address().port);
    web = await createViteServer({
      server: { host: "127.0.0.1", port: 0, hmr: false },
    });
    await web.listen();
    await page.goto(
      new URL("?list=ciba#grade7-term1/u01", web.resolvedUrls.local[0]).href,
    );
    await page.getByRole("link", { name: "看句填空" }).click();
    await expect(page.getByText("第 1 / 8 题")).toBeVisible();
    await expect(
      page.getByText(/People think this school is new/),
    ).toBeVisible();
    await expect(page.getByText(/二十年前|参考答案|第 45 题/)).toHaveCount(0);

    await page.getByRole("textbox", { name: "填写英文答案" }).fill(" FACT ");
    await page.getByRole("button", { name: "提交答案" }).click();
    await expect(page.getByText("回答正确")).toBeVisible();
    await expect(page.getByText(/二十年前/)).toBeVisible();
    await expect(
      page.getByRole("link", { name: /第 45 题（考点改编）/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: "下一题" }).click();
    await expect(page.getByText("第 2 / 8 题")).toBeVisible();
    await expect(page.getByText(/第 48 题|礼貌的做法/)).toHaveCount(0);

    await page.reload();
    await expect(page.getByText("第 2 / 8 题")).toBeVisible();
    await page.getByRole("textbox", { name: "填写英文答案" }).fill("timetable");
    await page.getByRole("button", { name: "提交答案" }).click();
    await expect(page.getByText("参考答案 · polite")).toBeVisible();
    await expect(page.getByText(/礼貌的做法/)).toBeVisible();
    await page.getByRole("link", { name: "返回单元词表" }).click();
    await expect(page.getByRole("link", { name: "看句填空" })).toBeVisible();
  } finally {
    if (oldPort === undefined) delete process.env.CIBA_PORT;
    else process.env.CIBA_PORT = oldPort;
    await web?.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("词霸 unit vocabulary reset requires confirmation and retries the same request", async ({
  page,
}) => {
  const rounds = [];
  let reads = 0;
  let resetRound = 7;
  await page.route(
    "**/api/ciba/reset-vocabulary/grade7-term1/u01",
    async (route) => {
      if (route.request().method() === "GET") {
        reads++;
        await route.fulfill({ json: { resetRound } });
        return;
      }
      rounds.push(route.request().postDataJSON().resetRound);
      if (rounds.length === 1) resetRound++;
      await route.fulfill(
        rounds.length === 1
          ? {
              status: 503,
              json: { code: "unavailable", message: "暂时无法保存，请重试。" },
            }
          : { json: { resetRound, applied: false } },
      );
    },
  );

  await page.goto("/?list=ciba");
  const reset = page.getByRole("button", { name: "清空本单元背单词记录" });
  const level = page.getByRole("link", { name: "初一上" });
  await expect(level).toBeVisible();
  await expect(page.getByRole("button", { name: /清空.*背单词/ })).toHaveCount(
    0,
  );
  await level.click();
  await page.getByRole("link", { name: "Unit 1", exact: true }).click();
  let confirmation;
  page.once("dialog", async (dialog) => {
    confirmation = dialog.message();
    await dialog.dismiss();
  });
  await reset.click();
  await expect(reset).toBeEnabled();
  expect(confirmation).toMatch(/初一上 · Unit 1.*每日背单词.*熟练度/s);
  expect(rounds).toEqual([]);

  page.once("dialog", (dialog) => dialog.accept());
  await reset.click();
  await expect(page.getByText("暂时无法保存，请重试。")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await reset.click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "这次清空已处理，后续的练习记录已保留。" }),
  ).toBeVisible();
  expect(rounds).toEqual([7, 7]);
  expect(reads).toBe(2);
  await page.getByRole("link", { name: "返回单元选择" }).click();
  await page.getByRole("link", { name: "总复习" }).click();
  await expect(
    page.getByRole("heading", { name: "初一上 · 总复习" }),
  ).toBeVisible();
  await expect(reset).toHaveCount(0);
});

test("词霸 selects a unit and asks one translation after three completed plays", async ({
  page,
}) => {
  const revision = "3".repeat(64);
  const reference = { id: "u01", title: "Unit 1", revision };
  const entries = ["apple", "banana", "carrot", "grape", "lemon", "pear"].map(
    (english, index) => ({
      id: `w00${index + 1}`,
      section: "word",
      english,
      chinese: `释义 ${index + 1}`,
      distractors: ["干扰甲", "干扰乙", "干扰丙"],
      page: 3,
    }),
  );
  let withdrawnEntry;
  const available = () => entries.filter(({ id }) => id !== withdrawnEntry);
  await page.route("**/ciba/catalog.json", (route) =>
    route.fulfill({
      json: {
        version: 1,
        levels: [{ id: "grade7-term1", label: "初一上", units: [reference] }],
      },
    }),
  );
  await page.route(`**/ciba/grade7-term1/u01.${revision}.json`, (route) =>
    route.fulfill({
      json: {
        version: 1,
        levelId: "grade7-term1",
        ...reference,
        entries: available(),
      },
    }),
  );
  await page.route("**/audio/ciba/*.wav", (route) =>
    route.fulfill({ body: "audio" }),
  );
  await page.route("**/audio/ciba/manifest.json", (route) =>
    route.fulfill({
      json: {
        version: 2,
        model: "qwen-audio-3.1-tts-flash",
        voice: "Luna_v3.1",
        rate: 1,
        sampleRate: 24000,
        entries: available().map(({ english }, index) => ({
          english,
          file: `${String(index + 1).repeat(64)}.wav`,
          sha256: "a".repeat(64),
          bytes: 100,
        })),
      },
    }),
  );
  await page.addInitScript(() => {
    window.cibaAudioStarts = 0;
    window.AudioContext = class {
      resume() {
        return Promise.resolve();
      }
      decodeAudioData() {
        return Promise.resolve({});
      }
      createBufferSource() {
        return {
          connect() {},
          disconnect() {},
          stop() {},
          start() {
            window.cibaAudioStarts++;
            window.finishCibaAudio = () => this.onended?.();
          },
        };
      }
    };
  });

  await page.goto("/");
  await page.getByRole("link", { name: /^词霸/ }).click();
  await page.getByRole("link", { name: "初一上" }).click();
  await page.getByRole("link", { name: "Unit 1" }).click();
  await expect(
    page.getByRole("heading", { name: "初一上 · Unit 1" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "每日练习" }).click();
  await expect(
    page.getByRole("heading", { name: "第 1 / 5 题" }),
  ).toBeVisible();
  for (let playing = 1; playing <= 3; playing++) {
    await expect
      .poll(() => page.evaluate(() => window.cibaAudioStarts))
      .toBe(playing);
    await expect(page.getByRole("radio")).toHaveCount(0);
    await page.evaluate(() => window.finishCibaAudio());
  }
  await expect(page.getByRole("radio")).toHaveCount(4);
  await page.getByRole("radio", { name: /^释义/ }).check();
  await page.getByRole("button", { name: "提交答案" }).click();
  await expect(page.getByText("回答正确")).toBeVisible();
  await page.getByRole("button", { name: "下一词" }).click();
  await expect.poll(() => page.evaluate(() => window.cibaAudioStarts)).toBe(4);
  await page.reload();
  await page.getByRole("button", { name: "每日练习" }).click();
  await expect(
    page.getByRole("heading", { name: "第 2 / 5 题" }),
  ).toBeVisible();
  withdrawnEntry = await page.evaluate(async () => {
    const { openCibaStore, startCibaPractice } = await import(
      "/src/ciba-store.js"
    );
    const connection = await openCibaStore();
    const batch = await startCibaPractice(
      connection,
      ["grade7-term1", "u01"],
      [],
    );
    connection.close();
    return batch.questions[batch.answers.length].entryId;
  });
  await page.reload();
  await page.getByRole("button", { name: "每日练习" }).click();
  await expect(page.getByText(/当前版本缺少今日练习所需录音/)).toBeVisible();
  expect(await page.evaluate(() => window.cibaAudioStarts)).toBe(0);
});

test("词霸 IndexedDB fixes the batch and grades duplicate submissions only once", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { openCibaStore, startCibaPractice, submitCibaAnswer } = await import(
      "/src/ciba-store.js"
    );
    const [first, second] = await Promise.all([
      openCibaStore(),
      openCibaStore(),
    ]);
    const unitKey = ["grade7-term1", "u99"];
    const entry = {
      id: "w001",
      english: "apple",
      chinese: "苹果",
      distractors: ["香蕉", "草莓", "梨"],
    };
    const [batch, competing] = await Promise.all(
      [first, second].map((database) =>
        startCibaPractice(database, unitKey, [entry]),
      ),
    );
    const [a, b] = await Promise.all(
      [first, second].map((database) =>
        submitCibaAnswer(
          database,
          unitKey,
          batch.day,
          entry.id,
          batch.questions[0].correctIndex,
        ),
      ),
    );
    const score = await new Promise((resolve, reject) => {
      const request = first
        .transaction("progress")
        .objectStore("progress")
        .get(unitKey);
      request.onsuccess = () => resolve(request.result[entry.id]);
      request.onerror = () => reject(request.error);
    });
    first.close();
    second.close();
    return { batch, competing, a, b, score };
  });
  expect(result.batch).toEqual(result.competing);
  expect(result.a).toEqual(result.b);
  expect(result.a.answers).toHaveLength(1);
  expect(result.score).toBe(1);
});

async function openPractice(page) {
  await page.goto("/?list=fltrp");
  await page.locator("#practice-workspace").waitFor();
}

async function mockVoices(page, british = true) {
  await page.addInitScript((available) => {
    class Utterance {
      constructor(text) {
        this.text = text;
      }
    }
    window.SpeechSynthesisUtterance = Utterance;
    let timer;
    const voices = [
      { lang: "en-US", name: "American", voiceURI: "us" },
      ...(available
        ? [{ lang: "en-GB", name: "British test voice", voiceURI: "uk" }]
        : []),
    ];
    const synth = {
      getVoices: () => voices,
      addEventListener() {},
      cancel() {
        clearTimeout(timer);
      },
      speak(u) {
        window.__spoken ??= [];
        window.__spoken.push({ text: u.text, lang: u.lang, voice: u.voice });
        timer = setTimeout(() => u.onend?.(), 50);
      },
    };
    Object.defineProperty(window, "speechSynthesis", {
      value: synth,
      configurable: true,
    });
  }, british);
}

test("glossary shows headwords, phonetics, extensions and accumulates saved lists", async ({
  page,
}) => {
  await mockVoices(page);
  await openPractice(page);
  await expect(page.getByRole("link", { name: /查看原词表/ })).toHaveCount(0);
  await page.getByRole("button", { name: "查看原词表" }).click();
  const dialog = page.locator("#glossary-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("tbody tr")).toHaveCount(161);
  await expect(
    dialog.locator('tr[data-english="without"] .phonetic'),
  ).toHaveText("/wɪˈðaʊt/");
  await expect(dialog.locator('tr[data-english="without"]')).toContainText(
    "缺乏，没有",
  );
  await expect(dialog.locator('tr[data-english="fact"]')).toContainText(
    "in fact",
  );
  await expect(dialog.locator('tr[data-english="in fact"]')).toContainText(
    "扩展自 fact",
  );
  await expect(
    dialog.locator('tr[data-english="primary school"]'),
  ).toContainText("扩展自 primary");
  await page.getByRole("button", { name: "关闭原词表" }).click();
  await expect(dialog).toBeHidden();

  const firstBatch = makeSource(
    [
      {
        items: [
          { english: "apple", chinese: "苹果" },
          { english: "green apple", chinese: "青苹果" },
        ],
      },
      { items: [{ english: "book", chinese: "书" }] },
    ],
    "本周新词",
    "legacy-batch-one",
  );
  const secondBatch = makeSource(
    [
      {
        items: [
          { english: "pear", chinese: "梨" },
          { english: "apple", chinese: "苹果" },
        ],
      },
    ],
    "再来一批",
    "legacy-batch-two",
  );
  const firstSnapshot = defaultSnapshot(builtinSource);
  firstSnapshot.source = firstBatch;
  firstSnapshot.glossary = mergeGlossary(firstSnapshot.glossary, firstBatch);
  const saveAndReload = async (snapshot) => {
    await page.evaluate(
      (value) =>
        localStorage.setItem("ipad-dictation:v1", JSON.stringify(value)),
      snapshot,
    );
    await page.reload();
  };
  await saveAndReload(firstSnapshot);
  await expect(page.locator("#source-title")).toHaveText("本周新词");
  await page.getByRole("button", { name: "查看原词表" }).click();
  await expect(dialog.locator("#glossary-eyebrow")).toHaveText("完整词表");
  await expect(dialog.locator("tbody tr")).toHaveCount(164);
  await expect(dialog.locator('tr[data-english="without"]')).toContainText(
    "缺乏，没有",
  );
  await expect(dialog.locator('tr[data-english="apple"]')).toContainText(
    "本周新词",
  );
  await expect(dialog.locator('tr[data-english="apple"] .phonetic')).toHaveText(
    "",
  );
  await expect(dialog.locator('tr[data-english="apple"]')).toContainText(
    "green apple",
  );
  await page.getByRole("button", { name: "关闭原词表" }).click();

  const secondSnapshot = {
    ...firstSnapshot,
    source: secondBatch,
    glossary: mergeGlossary(firstSnapshot.glossary, secondBatch),
    mistakes: [],
  };
  await saveAndReload(secondSnapshot);
  await expect(page.locator("#source-title")).toHaveText("再来一批");
  await page.getByRole("button", { name: "查看原词表" }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(165);
  await expect(dialog.locator('tr[data-english="apple"]')).toHaveCount(1);
  await expect(dialog.locator('tr[data-english="pear"]')).toContainText("梨");
  await expect(dialog.locator('tr[data-english="without"]')).toHaveCount(1);
  await page.getByRole("button", { name: "关闭原词表" }).click();
  await page.reload();
  await page.getByRole("button", { name: "查看原词表" }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(165);
  await expect(dialog.locator('tr[data-english="pear"]')).toContainText("梨");
  await page.getByRole("button", { name: "关闭原词表" }).click();

  page.once("dialog", (popup) => popup.accept());
  await page.locator("#builtin-button").click();
  await expect(page.locator("#source-title")).toHaveText("外研社七年级英语");
  await page.getByRole("button", { name: "查看原词表" }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(165);
  await expect(dialog.locator('tr[data-english="pear"]')).toContainText("梨");
  await page.setViewportSize({ width: 390, height: 844 });
  const without = dialog.locator('tr[data-english="without"]');
  await expect(without.locator("td.phonetic")).toBeHidden();
  await expect(without.locator(".phonetic-narrow")).toBeVisible();
  await expect(without.locator(".phonetic-narrow")).toHaveText("/wɪˈðaʊt/");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
});

test("iPad layout, English voice, hidden answers, pause and selected-item start", async ({
  page,
}) => {
  await mockVoices(page);
  await openPractice(page);
  await expect(page.locator("#review-list .phonetic").first()).toHaveText(
    "/wɪˈðaʊt/",
  );
  await expect(page.locator("#answers-list .phonetic").first()).toHaveText(
    "/wɪˈðaʊt/",
  );
  await expect(page.locator("#dictation-view .phonetic")).toHaveCount(0);
  await page.getByRole("button", { name: "② 纸上听写" }).click();
  await expect(page.locator("#review-view")).toBeHidden();
  await expect(page.locator("#dictation-view .phonetic")).toHaveCount(0);
  await page.getByRole("button", { name: "① 复习单词" }).click();
  await expect(page.locator("#source-summary")).toHaveText(
    "11 组 · 161 个听写项",
  );
  await expect(page.locator("#voice-select option")).toHaveCount(2);
  await expect(page.locator("#voice-select")).toHaveValue("bundled-en-GB");
  await page.locator("#voice-select").selectOption("uk");
  await page.getByRole("button", { name: "② 纸上听写" }).click();
  await expect(page.locator("#repeat-select")).toHaveValue("1");
  await expect(page.locator("#interval-input")).toHaveValue("10");
  await expect(page.locator("#review-view")).toBeHidden();
  await page.locator("#next").click();
  await page.locator("#play-toggle").click();
  await expect
    .poll(() => page.evaluate(() => window.__spoken?.at(-1).text))
    .toBe("sentence");
  await expect
    .poll(() => page.evaluate(() => window.__spoken?.at(-1).voice.lang))
    .toBe("en-GB");
  await expect(page.locator("#playback-title")).toHaveText("慢慢写，不着急");
  await page.locator("#play-toggle").click();
  await expect(page.locator("#playback-title")).toHaveText("已暂停");
  await page.locator('[data-interval="15"]').click();
  await expect(page.locator("#interval-input")).toHaveValue("15");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: `test-results/${test.info().project.name}-dictation.png`,
    fullPage: true,
  });
  await page.setViewportSize({ width: 1080, height: 810 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
});

test("web import controls are absent while playback and mistakes remain available", async ({
  page,
}) => {
  await mockVoices(page);
  await openPractice(page);
  await expect(page.locator("#import-open")).toHaveCount(0);
  await expect(page.locator("#import-dialog")).toHaveCount(0);
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
  await expect(page.locator("#source-title")).toHaveText("外研社七年级英语");
  await expect(page.locator("#group-list button")).toHaveCount(11);
  await page.locator("#voice-select").selectOption("uk");
  await page.getByRole("button", { name: "朗读 without", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.__spoken?.at(-1).text))
    .toBe("without");
  await page.getByRole("button", { name: "③ 核对答案" }).click();
  await page
    .getByRole("checkbox", { name: "标记错词 without", exact: true })
    .check();
  await page.reload();
  await expect(page.locator("#mistakes-count")).toHaveText("1");
});

test("saved custom text is safe, mistakes survive refresh and wrong words can be removed", async ({
  page,
}) => {
  await mockVoices(page);
  const source = makeSource(
    [
      {
        items: [
          { english: "hello", chinese: "<img src=x onerror=alert(1)>" },
          { english: "primary school", chinese: "小学" },
        ],
      },
    ],
    "新词表",
    "legacy-custom",
  );
  await page.addInitScript((snapshot) => {
    if (!localStorage.getItem("ipad-dictation:v1"))
      localStorage.setItem("ipad-dictation:v1", JSON.stringify(snapshot));
  }, defaultSnapshot(source));
  await openPractice(page);
  await expect(page.locator("#source-title")).toHaveText("新词表");
  await expect(page.locator("#review-list")).toContainText(
    "<img src=x onerror=alert(1)>",
  );
  await expect(page.locator("#review-list img")).toHaveCount(0);
  await page.getByRole("button", { name: "③ 核对答案" }).click();
  await page
    .getByRole("checkbox", { name: "标记错词 hello", exact: true })
    .check();
  await page.reload();
  await expect(page.locator("#mistakes-count")).toHaveText("1");
  await page.locator("#mistakes-open").click();
  await expect(page.locator("#item-count")).toHaveText("1 个听写项");
  await page.getByRole("button", { name: "③ 核对答案" }).click();
  // The row removes itself immediately, so assert the resulting queue rather than the detached checkbox.
  await page
    .getByRole("checkbox", { name: "标记错词 hello", exact: true })
    .click();
  await expect(page.locator("#item-count")).toHaveText("0 个听写项");
});

test("bundled audio plays and advances without any system British voice", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, "speechSynthesis", {
      value: undefined,
      configurable: true,
    }),
  );
  await openPractice(page);
  await expect(page.locator("#voice-select")).toHaveValue("bundled-en-GB");
  await expect(page.locator("#voice-preview")).toBeEnabled();
  await page.locator("#voice-preview").click();
  await expect(page.locator("#playback-title")).toHaveText("听一词，写一词。");
  await page.getByRole("button", { name: "② 纸上听写" }).click();
  await page.locator("#interval-input").fill("1");
  await page.locator("#interval-input").dispatchEvent("change");
  await page.locator("#play-toggle").click();
  await expect(page.locator("#progress-label")).toContainText("第 2 / 10 项", {
    timeout: 15000,
  });
  await page.locator("#play-toggle").click();
  expect(await page.evaluate(() => window.__spoken?.length || 0)).toBe(0);
});

test("bundled and Aliyun recordings request media playback before creating an iPad audio context", async ({
  page,
}) => {
  const wav = await readFile("public/audio/guitar.wav");
  const file = `${"d".repeat(64)}.wav`;
  await page.route("**/audio/aliyun/manifest.json", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        version: 1,
        voice: "emily",
        speechRate: 0,
        entries: [
          {
            english: "without",
            file,
            sha256: "e".repeat(64),
            bytes: wav.length,
          },
        ],
      }),
    }),
  );
  await page.route(`**/audio/aliyun/${file}`, (route) =>
    route.fulfill({ contentType: "audio/wav", body: wav }),
  );
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "audioSession", {
      value: { type: "auto" },
      configurable: true,
    });
    const NativeContext = window.AudioContext;
    window.__recordedStarts = 0;
    window.AudioContext = class extends NativeContext {
      constructor(...args) {
        if (navigator.audioSession.type !== "playback")
          throw new Error("The device mutes ambient recorded audio.");
        super(...args);
      }
      createBufferSource(...args) {
        const source = super.createBufferSource(...args);
        const start = source.start.bind(source);
        source.start = (...startArgs) => {
          window.__recordedStarts++;
          return start(...startArgs);
        };
        return source;
      }
    };
  });
  await openPractice(page);
  expect(await page.evaluate(() => navigator.audioSession.type)).toBe("auto");
  let starts = 0;
  for (const voice of ["bundled-en-GB", "aliyun-en-GB"]) {
    await page.locator("#voice-select").selectOption(voice);
    await page.evaluate(() => (navigator.audioSession.type = "ambient"));
    await page.locator("#voice-preview").click();
    await expect
      .poll(() => page.evaluate(() => window.__recordedStarts))
      .toBe(++starts);
    expect(await page.evaluate(() => navigator.audioSession.type)).toBe(
      "playback",
    );
    await expect(page.locator("#playback-title")).toHaveText(
      "听一词，写一词。",
    );
  }
});

test("preview preserves selected item and repeat settings, voice refresh preserves pause", async ({
  page,
}) => {
  await mockVoices(page);
  await openPractice(page);
  await page.locator("#voice-select").selectOption("uk");
  await page.getByRole("button", { name: "② 纸上听写" }).click();
  await page.locator("#repeat-select").selectOption("2");
  await page.locator("#next").click();
  await page.locator("#voice-preview").click();
  await expect(page.locator("#playback-title")).toHaveText("听一词，写一词。");
  await page.locator("#play-toggle").click();
  await expect
    .poll(() => page.evaluate(() => window.__spoken?.at(-1).text))
    .toBe("sentence");
  await expect(page.locator("#playback-title")).toHaveText("稍候，再听一遍");
  await page.locator("#play-toggle").click();
  await expect(page.locator("#voice-preview")).toBeDisabled();
  await page.locator("#voices-refresh").click();
  await expect(page.locator("#playback-title")).toHaveText("已暂停");
  await page.locator("#play-toggle").click();
  await expect.poll(() => page.evaluate(() => window.__spoken?.length)).toBe(3);
});

test("unknown saved audio blocks a session but allows explicit system British speech", async ({
  page,
}) => {
  await mockVoices(page);
  const source = makeSource(
    [
      {
        items: [
          { english: "without", chinese: "没有" },
          { english: "new unfamiliar phrase", chinese: "新词" },
        ],
      },
    ],
    "旧词表",
    "legacy-missing",
  );
  await page.addInitScript((snapshot) => {
    localStorage.setItem("ipad-dictation:v1", JSON.stringify(snapshot));
  }, defaultSnapshot(source));
  await openPractice(page);
  await expect(page.locator("#voice-help")).toContainText("1 / 2");
  await expect(page.locator("#review-start")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "播放 without", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", {
      name: "播放 new unfamiliar phrase",
      exact: true,
    }),
  ).toBeDisabled();
  await page.locator("#voice-select").selectOption("uk");
  await page.locator("#review-start").click();
  await expect
    .poll(() => page.evaluate(() => window.__spoken?.at(-1).text))
    .toBe("without");
});

test("audio download failure stops without switching voices or advancing", async ({
  page,
}) => {
  await mockVoices(page);
  await page.route("**/audio/without.wav", (route) =>
    route.fulfill({ status: 404 }),
  );
  await openPractice(page);
  await page.locator("#review-start").click();
  await expect(page.locator("#playback-title")).toHaveText("朗读暂时停止");
  await expect(page.locator("#playback-help")).toContainText("404");
  await expect(page.locator("#progress-label")).toContainText("第 1 / 10 项");
  expect(await page.evaluate(() => window.__spoken?.length || 0)).toBe(0);
});

test("malformed saved data stay intact until explicit recovery", async ({
  page,
}) => {
  await mockVoices(page);
  await openPractice(page);
  await page.evaluate(() =>
    localStorage.setItem("ipad-dictation:v1", "broken"),
  );
  await page.reload();
  await expect(page.locator("#storage-warning")).toContainText("尚未覆盖");
  await page.getByRole("button", { name: "② 纸上听写" }).click();
  await page.locator('[data-interval="15"]').click();
  expect(
    await page.evaluate(() => localStorage.getItem("ipad-dictation:v1")),
  ).toBe("broken");
  await page.locator("#storage-recover").click();
  expect(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("ipad-dictation:v1")).settings.interval,
    ),
  ).toBe(15);
});

test("a newly published list appears after refresh, plays Aliyun audio and respects later manual choice", async ({
  page,
}) => {
  const wav = await readFile("public/audio/guitar.wav");
  const file = `${"a".repeat(64)}.wav`;
  let version = 0;
  const published = (word, hash) => ({
    version: 1,
    source: makeSource(
      [{ label: "第 1 组", items: [{ english: word, chinese: "测试" }] }],
      `命令词表 ${word}`,
      `cli-${hash.repeat(64)}`,
    ),
  });
  const lists = [
    null,
    published("newword", "a"),
    published("nextword", "b"),
    published("missingword", "c"),
  ];
  await page.route("**/audio/aliyun/manifest.json", (route) =>
    version === 0
      ? route.fulfill({ status: 404 })
      : route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            version: 1,
            voice: "emily",
            speechRate: 0,
            entries: ["newword", "nextword"].map((english) => ({
              english,
              file,
              sha256: "b".repeat(64),
              bytes: wav.length,
            })),
          }),
        }),
  );
  await page.route("**/audio/aliyun/active-list.json", (route) =>
    version === 0
      ? route.fulfill({ status: 404 })
      : route.fulfill({
          contentType: "application/json",
          body: JSON.stringify(lists[version]),
        }),
  );
  await page.route(`**/audio/aliyun/${file}`, (route) =>
    route.fulfill({ contentType: "audio/wav", body: wav }),
  );
  await openPractice(page);
  await expect(page.locator("#source-title")).toHaveText("外研社七年级英语");
  version = 1;
  await page.reload();
  await expect(page.locator("#source-title")).toHaveText("命令词表 newword");
  await expect(page.locator("#voice-select")).toHaveValue("aliyun-en-GB");
  await page.locator("#voice-preview").click();
  await expect(page.locator("#playback-title")).toHaveText("听一词，写一词。");
  await page.getByRole("button", { name: "③ 核对答案" }).click();
  await page.getByRole("checkbox", { name: "标记错词 newword" }).check();
  await page.reload();
  await expect(page.locator("#mistakes-count")).toHaveText("1");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#builtin-button").click();
  await page.reload();
  await expect(page.locator("#source-title")).toHaveText("外研社七年级英语");
  version = 2;
  await page.reload();
  await expect(page.locator("#source-title")).toHaveText("命令词表 nextword");
  await expect(page.locator("#mistakes-count")).toHaveText("0");
  version = 3;
  await page.reload();
  await expect(page.locator("#source-title")).toHaveText("命令词表 nextword");
  await expect(page.locator("#message")).toContainText("未覆盖");
});

test("premium publication switches voice without losing same-list mistakes and survives a broken standard catalog", async ({
  page,
}) => {
  const wav = await readFile("public/audio/guitar.wav");
  const file = `${"a".repeat(64)}.wav`;
  const entries = [
    { english: "apple", file, sha256: "b".repeat(64), bytes: wav.length },
  ];
  const source = makeSource(
    [{ items: [{ english: "apple", chinese: "苹果" }] }],
    "精品测试",
    `cli-${"d".repeat(64)}`,
  );
  let phase = 0;
  await page.route("**/audio/aliyun/manifest.json", (route) =>
    route.fulfill({
      contentType: "application/json",
      body:
        phase === 2
          ? "broken"
          : JSON.stringify({
              version: 1,
              voice: "emily",
              speechRate: 0,
              entries,
            }),
    }),
  );
  await page.route("**/audio/aliyun/premium/manifest.json", (route) =>
    phase === 0
      ? route.fulfill({ status: 404 })
      : route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            version: 2,
            model: "qwen-audio-3.1-tts-flash",
            voice: "Emily_v3.1",
            rate: 1,
            sampleRate: 24000,
            entries,
          }),
        }),
  );
  await page.route("**/audio/aliyun/active-list.json", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        version: 1,
        source,
        audioQuality: phase === 0 ? "standard" : "premium",
      }),
    }),
  );
  await page.route(`**/audio/aliyun/**/${file}`, (route) =>
    route.fulfill({ contentType: "audio/wav", body: wav }),
  );
  await openPractice(page);
  await expect(page.locator("#voice-select")).toHaveValue("aliyun-en-GB");
  await page.getByRole("button", { name: "③ 核对答案" }).click();
  await page.getByRole("checkbox", { name: "标记错词 apple" }).check();
  phase = 1;
  await page.reload();
  await expect(page.locator("#voice-select")).toHaveValue(
    "aliyun-premium-en-GB",
  );
  await expect(page.locator("#mistakes-count")).toHaveText("1");
  await expect(page.locator("#voice-select option")).toContainText([
    "预置英音",
    "阿里云英音",
    "阿里云精品英音",
  ]);
  const audio = page.waitForResponse((response) =>
    response.url().includes(`/audio/aliyun/premium/${file}`),
  );
  await page.locator("#voice-preview").click();
  expect((await audio).status()).toBe(200);
  await expect(page.locator("#playback-title")).toHaveText("听一词，写一词。");
  await page.locator("#voice-select").selectOption("aliyun-en-GB");
  await page.reload();
  await expect(page.locator("#voice-select")).toHaveValue("aliyun-en-GB");
  await expect(page.locator("#mistakes-count")).toHaveText("1");
  await page.locator("#voice-select").selectOption("aliyun-premium-en-GB");
  phase = 2;
  await page.reload();
  await expect(page.locator("#voice-select")).toHaveValue(
    "aliyun-premium-en-GB",
  );
  await expect(page.locator("#source-title")).toHaveText("精品测试");
  await expect(page.locator("#voice-help")).toContainText("精品英音覆盖 1 / 1");
  await expect(page.locator("#mistakes-count")).toHaveText("1");
});

test("词霸 term review draws twenty vocabulary entries from all displayed units", async ({
  page,
}) => {
  const revision = "e".repeat(64);
  const units = [1, 2].map((number) => ({
    id: `u0${number}`,
    title: `Unit ${number}`,
    revision,
  }));
  const levelId = "grade7-term1";
  const content = units.map((unit, unitIndex) => ({
    ...unit,
    version: 1,
    levelId,
    entries: [
      ...Array.from("abcdefghij", (letter, index) => ({
        id: `w${String(index + 1).padStart(3, "0")}`,
        section: "word",
        english: `${unitIndex ? "beta" : "alpha"} ${letter}`,
        chinese: `释义 ${unitIndex} ${index}`,
        page: 3,
        distractors: ["干扰甲", "干扰乙", "干扰丙"],
        ...(index === 0 ? { ipa: [{ text: "ˈælfə" }] } : {}),
      })),
      {
        id: "p001",
        section: "phrase",
        english: "take care",
        chinese: "保重",
        distractors: ["出发", "拒绝", "抵达"],
        page: 3,
      },
    ],
  }));
  await page.route("**/ciba/catalog.json", (route) =>
    route.fulfill({
      json: { version: 1, levels: [{ id: levelId, label: "初一上", units }] },
    }),
  );
  for (const unit of content)
    await page.route(
      `**/ciba/${levelId}/${unit.id}.${revision}.json`,
      (route) => route.fulfill({ json: unit }),
    );
  const recordings = [
    ...new Set(
      content.flatMap((unit) => unit.entries.map((entry) => entry.english)),
    ),
  ];
  await page.route("**/audio/ciba/manifest.json", (route) =>
    route.fulfill({
      json: {
        version: 2,
        model: "qwen-audio-3.1-tts-flash",
        voice: "Luna_v3.1",
        rate: 1,
        sampleRate: 24000,
        entries: recordings.map((english, index) => ({
          english,
          file: `${String(index + 1).padStart(64, "0")}.wav`,
          sha256: "a".repeat(64),
          bytes: 100,
        })),
      },
    }),
  );
  await page.route("**/audio/ciba/*.wav", (route) =>
    route.fulfill({ body: "audio" }),
  );
  await page.addInitScript(() => {
    window.AudioContext = class {
      resume() {
        return Promise.resolve();
      }
      decodeAudioData() {
        return Promise.resolve({});
      }
      createBufferSource() {
        return {
          connect() {},
          disconnect() {},
          stop() {},
          start() {
            queueMicrotask(() => this.onended?.());
          },
        };
      }
    };
  });
  await page.goto("/?list=ciba#grade7-term1");
  await page.getByRole("link", { name: "Unit 1" }).click();
  await expect(page.getByText("/ˈælfə/", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "每日练习" }).click();
  await expect(
    page.getByRole("heading", { name: "第 1 / 5 题" }),
  ).toBeVisible();
  for (let answered = 1; answered <= 5; answered++) {
    await page.getByRole("radio").first().check();
    await page.getByRole("button", { name: "提交答案" }).click();
    await page
      .getByRole("button", { name: answered < 5 ? "下一词" : "查看结果" })
      .click();
  }
  await expect(
    page.getByRole("heading", { name: "本批练习已完成" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "下一批题" })).toBeEnabled();
  await page.getByRole("link", { name: "返回单元选择" }).click();

  await page.getByRole("link", { name: "总复习" }).click();
  await page.getByRole("button", { name: "开始总复习" }).click();
  await expect(
    page.getByRole("heading", { name: "第 1 / 20 题" }),
  ).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(4);
  const batches = await page.evaluate(async () => {
    const { openCibaStore, startCibaPractice } = await import(
      "/src/ciba-store.js"
    );
    const store = await openCibaStore();
    try {
      return await Promise.all(
        ["u01", "review"].map((id) =>
          startCibaPractice(store, ["grade7-term1", id], []),
        ),
      );
    } finally {
      store.close();
    }
  });
  expect(batches[0].questions).toHaveLength(5);
  expect(
    new Set(batches[1].questions.map(({ entryId }) => entryId)),
  ).toHaveProperty("size", 20);
  expect(batches[1].questions.map(({ english }) => english).sort()).toEqual(
    recordings.filter((english) => english !== "take care").sort(),
  );
  const first = batches[1].questions[0];
  await page.getByRole("radio", { name: first.chinese, exact: true }).check();
  await page.getByRole("button", { name: "提交答案" }).click();
  await expect(page.getByText("回答正确")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "开始总复习" }).click();
  await expect(
    page.getByRole("heading", { name: "第 2 / 20 题" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "下一批题" }).click();
  await expect(
    page.getByRole("heading", { name: "第 1 / 20 题" }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "开始总复习" }).click();
  await expect(
    page.getByRole("heading", { name: "第 1 / 20 题" }),
  ).toBeVisible();
});

test("词霸 concurrent next batches retain prior answers and reject stale submissions", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const {
      openCibaStore,
      startCibaPractice,
      nextCibaBatch,
      submitCibaAnswer,
    } = await import("/src/ciba-store.js");
    const connections = await Promise.all([openCibaStore(), openCibaStore()]);
    const [firstTab, secondTab] = connections;
    const scope = ["grade7-term1", "u01"];
    const entries = [
      {
        id: "w001",
        english: "one",
        chinese: "一",
        distractors: ["二", "三", "四"],
      },
    ];
    const read = (store, key) =>
      new Promise((resolve, reject) => {
        const request = firstTab.transaction(store).objectStore(store).get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    try {
      const first = await startCibaPractice(firstTab, scope, entries);
      const grade = (database, batch) => {
        const question = batch.questions[0];
        return submitCibaAnswer(
          database,
          scope,
          batch.day,
          question.entryId,
          question.correctIndex,
          batch.round,
        );
      };
      await grade(firstTab, first);
      const rounds = await Promise.all(
        connections.map((database) =>
          nextCibaBatch(database, scope, entries, first),
        ),
      );
      const staleError = await grade(secondTab, first).then(
        () => null,
        (error) => error.message,
      );
      const next = await startCibaPractice(firstTab, scope, []);
      const firstAnswers = (await read("batches", [...scope, first.day]))
        .answers;
      const nextAnswers = (await grade(secondTab, next)).answers;
      return {
        rounds,
        next,
        firstAnswers,
        nextAnswers,
        staleError,
        progress: await read("progress", scope),
      };
    } finally {
      for (const database of connections) database.close();
    }
  });
  expect(result.rounds).toEqual([result.next, result.next]);
  expect(result.next.round).toBe(1);
  expect(result.next.answers).toEqual([]);
  expect(result.staleError).toContain("批次已更新");
  expect(result.firstAnswers).toHaveLength(1);
  expect(result.nextAnswers).toHaveLength(1);
  expect(result.progress).toEqual({ w001: 2 });
});

test("词霸 unit word list numbers 词汇 and 重点短语 in one continuous sequence", async ({
  page,
}) => {
  await page.goto("/?list=ciba#grade7-term1/u01");
  const sections = page.locator(".ciba-words");
  await expect(sections).toHaveCount(2);
  const lists = await sections.evaluateAll((nodes) =>
    nodes.map((section) => {
      const list = section.querySelector("ol");
      return {
        title: section.querySelector("h3").textContent,
        start: list?.start,
        count: list?.querySelectorAll(":scope > li").length ?? 0,
        numbered: list
          ? getComputedStyle(list).listStyleType === "decimal"
          : false,
      };
    }),
  );
  const [words, phrases] = lists;
  expect(words.title).toBe(`词汇（${words.count}）`);
  expect(phrases.title).toBe(`重点短语（${phrases.count}）`);
  expect(words.count).toBeGreaterThan(0);
  expect(phrases.count).toBeGreaterThan(0);
  expect(words.start).toBe(1);
  expect(phrases.start).toBe(words.count + 1);
  expect(lists.every(({ numbered }) => numbered)).toBe(true);
});
