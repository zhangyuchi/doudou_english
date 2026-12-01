import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importCibaUnit, verifyCibaAssets } from "../scripts/ciba-content.mjs";
import { generateAudio } from "../scripts/generate-aliyun-audio.mjs";
import {
  cibaRecordingKey,
  cibaUnitFile,
  validateCibaUnit,
} from "../src/ciba-data.js";

test("published Grade 7 term 1 vocabulary has British IPA matched to each sense", async () => {
  const base = new URL("../public/ciba/", import.meta.url);
  const catalog = JSON.parse(await readFile(new URL("catalog.json", base)));
  const level = catalog.levels.find(({ id }) => id === "grade7-term1");
  const distinctPresent = {};
  for (const reference of level.units) {
    const path = new URL(cibaUnitFile(level.id, reference), base);
    const { entries } = validateCibaUnit(
      JSON.parse(await readFile(path)),
      level.id,
      reference,
    );
    for (const entry of entries) {
      if (entry.section === "word")
        assert.ok(entry.ipa?.length, `${reference.title}: ${entry.english}`);
      if (entry.section === "word" && entry.english === "present")
        distinctPresent[reference.id] = entry.ipa;
    }
  }
  assert.deepEqual(distinctPresent.u01, [
    { text: "ˈprezənt", sense: "礼物" },
    { text: "prɪˈzent", sense: "呈现" },
  ]);
  assert.deepEqual(distinctPresent.u04, [{ text: "ˈprezənt" }]);
  assert.deepEqual(distinctPresent.u06, [{ text: "prɪˈzent" }]);
});

test("importing another unit preserves earlier revisions and requires recorded audio", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ciba-content-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, "unit.json");
  const draft = {
    levelId: "grade7-term1",
    levelLabel: "初一上",
    id: "u01",
    title: "Unit 1",
    entries: [
      {
        id: "w001",
        section: "word",
        english: "guitar",
        chinese: "吉他",
        page: 3,
        distractors: ["钢琴", "小提琴", "长笛"],
      },
    ],
  };
  await writeFile(input, JSON.stringify(draft));
  const first = await importCibaUnit(input, root, false);
  assert.equal(await verifyCibaAssets(root, true), null);
  assert.equal(
    (await importCibaUnit(input, root, true)).revision,
    first.revision,
  );
  await writeFile(
    input,
    JSON.stringify({ ...draft, id: "u02", title: "Unit 2" }),
  );
  await importCibaUnit(input, root, true);

  const catalog = JSON.parse(await readFile(join(root, "ciba/catalog.json")));
  assert.deepEqual(
    catalog.levels[0].units.map((unit) => unit.id),
    ["u01", "u02"],
  );
  assert.equal(catalog.levels[0].units[0].revision, first.revision);
  await assert.rejects(verifyCibaAssets(root), /录音清单尚未生成/);

  const audioDir = join(root, "audio/ciba");
  const recorded = await readFile("public/audio/guitar.wav");
  const file = `${"a".repeat(64)}.wav`;
  const sha256 = createHash("sha256").update(recorded).digest("hex");
  await mkdir(audioDir, { recursive: true });
  await writeFile(join(audioDir, file), recorded);
  await writeFile(
    join(audioDir, "manifest.json"),
    JSON.stringify({
      version: 2,
      model: "qwen-audio-3.1-tts-flash",
      voice: "Luna_v3.1",
      rate: 1,
      sampleRate: 24000,
      entries: [{ english: "guitar", file, sha256, bytes: recorded.length }],
    }),
  );
  const { entries, units, words } = await verifyCibaAssets(root);
  assert.deepEqual(
    { entries, units, words: [...words] },
    { entries: 2, units: 2, words: ["guitar"] },
  );
  await writeFile(join(audioDir, file), "corrupted");
  await assert.rejects(verifyCibaAssets(root), /录音缺失或校验失败/);
});

test("Luna receives distinct SSML for two pronunciations of the same spelling", async (t) => {
  const outputDirectory = await mkdtemp(join(tmpdir(), "ciba-pronunciation-"));
  t.after(() => rm(outputDirectory, { recursive: true, force: true }));
  const recorded = await readFile("public/audio/guitar.wav");
  const noun = { english: "present", phonemes: "P R EH1 Z AH0 N T" };
  const verb = { english: "present", phonemes: "P R IH0 Z EH1 N T" };
  const keys = [cibaRecordingKey(noun), cibaRecordingKey(verb)];
  assert.notEqual(keys[0], keys[1]);
  const requests = [];
  await generateAudio({
    words: keys,
    pronunciations: new Map([
      [keys[0], noun],
      [keys[1], verb],
    ]),
    outputDirectory,
    quality: "premium",
    voice: "Luna_v3.1",
    execute: true,
    env: {
      DASHSCOPE_API_KEY: "test-key",
      DASHSCOPE_WORKSPACE_ID: "test-space",
    },
    log() {},
    fetch: async (_url, request) => {
      if (request.method === "POST") {
        requests.push(JSON.parse(request.body).input);
        return Response.json({
          output: {
            finish_reason: "stop",
            audio: {
              url: "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/ciba.wav",
            },
          },
        });
      }
      return new Response(recorded, {
        headers: { "Content-Type": "audio/wav" },
      });
    },
  });
  assert.equal(requests.length, 2);
  assert.ok(
    requests.every(
      ({ enable_ssml, voice }) => enable_ssml && voice === "Luna_v3.1",
    ),
  );
  assert.match(requests[0].text, /ph="P R EH1 Z AH0 N T">present</);
  assert.match(requests[1].text, /ph="P R IH0 Z EH1 N T">present</);
  const manifest = JSON.parse(
    await readFile(join(outputDirectory, "manifest.json")),
  );
  assert.notEqual(manifest.entries[0].file, manifest.entries[1].file);
});
