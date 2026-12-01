import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import {
  cibaClozeFile,
  cibaRecordingKey,
  cibaUnitFile,
  validateCibaCatalog,
  validateCibaCloze,
  validateCibaUnit,
} from "../src/ciba-data.js";
import { premiumModel, validateCibaAudio } from "../src/aliyun-audio.js";
import {
  atomicWrite,
  generateAudio,
  validateWav,
} from "./generate-aliyun-audio.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const filename = fileURLToPath(import.meta.url);
const digest = (data) => createHash("sha256").update(data).digest("hex");
const audioDefaults = {
  version: 2,
  model: premiumModel,
  voice: "Luna_v3.1",
  rate: 1,
  sampleRate: 24000,
};

async function readJson(path, optional = false) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (optional && error.code === "ENOENT") return null;
    throw error;
  }
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function importCibaUnit(input, root, execute) {
  const { levelId, levelLabel, id, title, entries, sources } =
    await readJson(input);
  const body = { version: 1, levelId, id, title, entries, sources };
  const revision = digest(JSON.stringify(body));
  const unit = { ...body, revision };
  const reference = { id, title, revision };
  const level = { id: levelId, label: levelLabel, units: [reference] };
  validateCibaCatalog({ version: 1, levels: [level] });
  validateCibaUnit(unit, levelId, reference);
  if (execute) {
    const directory = join(root, "ciba");
    await mkdir(directory, { recursive: true });
    const lock = join(directory, ".import.lock");
    await mkdir(lock);
    try {
      const path = join(directory, "catalog.json");
      const catalog = validateCibaCatalog(
        (await readJson(path, true)) ?? { version: 1, levels: [] },
      );
      const previous = catalog.levels.find((item) => item.id === levelId);
      if (previous) {
        if (previous.units.find((item) => item.id === id)?.cloze)
          reference.cloze = true;
        previous.label = levelLabel;
        previous.units = [
          ...previous.units.filter((item) => item.id !== id),
          reference,
        ];
        previous.units.sort(
          (a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)),
        );
      } else {
        catalog.levels.push(level);
        catalog.levels.sort((a, b) =>
          a.id.localeCompare(b.id, "en", { numeric: true }),
        );
      }
      // Existing catalog readers can follow their immutable unit paths until the new catalog is ready.
      await writeJson(join(directory, cibaUnitFile(levelId, reference)), unit);
      await writeJson(path, catalog);
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }
  return unit;
}

async function loadWords(root, optional) {
  const directory = join(root, "ciba");
  const payload = await readJson(join(directory, "catalog.json"), optional);
  if (!payload) return null;
  const catalog = validateCibaCatalog(payload);
  const words = new Set();
  const pronunciations = new Map();
  let units = 0,
    entries = 0;
  for (const level of catalog.levels) {
    for (const unit of level.units) {
      const content = validateCibaUnit(
        await readJson(join(directory, cibaUnitFile(level.id, unit))),
        level.id,
        unit,
      );
      const { revision, ...body } = content;
      if (digest(JSON.stringify(body)) !== revision)
        throw new Error(`单元内容与修订号不匹配：${level.label} ${unit.title}`);
      if (unit.cloze)
        validateCibaCloze(
          await readJson(join(directory, cibaClozeFile(level.id, unit))),
          content.entries,
        );
      units++;
      entries += content.entries.length;
      for (const entry of content.entries) {
        const key = cibaRecordingKey(entry);
        words.add(key);
        if (entry.phonemes) pronunciations.set(key, entry);
      }
    }
  }
  return { words, pronunciations, units, entries };
}

async function matchesRecording(directory, entry) {
  try {
    const audio = await readFile(join(directory, entry.file));
    validateWav(audio);
    return audio.length === entry.bytes && digest(audio) === entry.sha256;
  } catch (error) {
    if (error.code && error.code !== "ENOENT") throw error;
    return false;
  }
}

export async function verifyCibaAssets(root, optional = false) {
  const content = await loadWords(root, optional);
  if (!content) return null;
  const directory = join(root, "audio/ciba");
  const payload = await readJson(join(directory, "manifest.json"), true);
  if (!payload) throw new Error("词霸录音清单尚未生成，请先补齐音频。");
  const manifest = validateCibaAudio(payload);
  const index = new Map(
    manifest.entries.map((entry) => [entry.english, entry]),
  );
  for (const word of content.words) {
    const entry = index.get(word);
    if (!entry || !(await matchesRecording(directory, entry)))
      throw new Error(`词霸录音缺失或校验失败：${word}`);
  }
  return content;
}

async function prepareAudio(root, execute) {
  const content = await loadWords(root, false);
  const target = join(root, "audio/ciba");
  const original = join(root, "audio/aliyun/premium");
  const manifestPath = join(target, "manifest.json");
  const current = validateCibaAudio(
    (await readJson(manifestPath, true)) ?? { ...audioDefaults, entries: [] },
  );
  const originalManifest = await readJson(
    join(original, "manifest.json"),
    true,
  );
  const matchingOriginal =
    originalManifest?.version === 2 &&
    originalManifest.voice === audioDefaults.voice &&
    originalManifest.model === audioDefaults.model &&
    originalManifest.rate === audioDefaults.rate;
  const reusable = matchingOriginal
    ? validateCibaAudio(originalManifest).entries
    : [];
  const existing = new Map(
    current.entries.map((entry) => [entry.english, entry]),
  );
  const imported = [];
  for (const entry of reusable) {
    if (!content.words.has(entry.english)) continue;
    const saved = existing.get(entry.english);
    if (saved && (await matchesRecording(target, saved))) continue;
    if (await matchesRecording(original, entry)) imported.push(entry);
  }
  let pending = 0;
  const importedWords = new Set(imported.map((entry) => entry.english));
  for (const word of content.words) {
    const saved = existing.get(word);
    if (
      !importedWords.has(word) &&
      !(saved && (await matchesRecording(target, saved)))
    )
      pending++;
  }
  console.log(
    `词霸 ${content.units} 个单元，${content.words.size} 种读法，本地已齐 ${content.words.size - imported.length - pending} 项，可复用外研社 ${imported.length} 项，需生成 ${pending} 项。`,
  );
  if (!execute) return;
  if (imported.length) {
    await mkdir(target, { recursive: true });
    for (const entry of imported) {
      const bytes = await readFile(join(original, entry.file));
      await atomicWrite(join(target, entry.file), bytes);
      existing.set(entry.english, entry);
    }
    await writeJson(manifestPath, {
      ...audioDefaults,
      entries: [...existing.values()],
    });
  }
  if (pending) {
    if (
      !process.env.DASHSCOPE_API_KEY?.trim() ||
      !process.env.DASHSCOPE_WORKSPACE_ID?.trim()
    )
      throw new Error(
        "缺少 DASHSCOPE_API_KEY 或 DASHSCOPE_WORKSPACE_ID，请在 .env.local 中配置以补齐剩余录音。",
      );
    const words = [...content.words];
    for (let offset = 0; offset < words.length; offset += 1500)
      await generateAudio({
        words: words.slice(offset, offset + 1500),
        pronunciations: content.pronunciations,
        outputDirectory: target,
        quality: "premium",
        voice: audioDefaults.voice,
        rate: audioDefaults.rate,
        execute: true,
      });
  }
  await verifyCibaAssets(root);
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  const { values } = parseArgs({
    args,
    options: {
      input: { type: "string" },
      root: { type: "string" },
      execute: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const root = resolve(values.root ?? join(projectRoot, "public"));
  if (values.help) {
    console.log(
      "npm run ciba:import -- --input UNIT.json [--execute]\nnpm run ciba:audio -- [--execute]\nnpm run ciba:check -- [--root dist]",
    );
  } else if (action === "import" && values.input) {
    const unit = await importCibaUnit(values.input, root, values.execute);
    console.log(
      `${values.execute ? "已登记" : "预演"} ${unit.levelId} ${unit.title}，${unit.entries.length} 项。`,
    );
  } else if (action === "audio") {
    if (!values.execute) return prepareAudio(root, false);
    const parent = join(root, "audio");
    await mkdir(parent, { recursive: true });
    const lock = join(parent, ".ciba-audio.lock");
    await mkdir(lock);
    try {
      await prepareAudio(root, true);
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  } else if (action === "check") {
    const content = await verifyCibaAssets(root);
    console.log(
      `词霸校验通过：${content.units} 个单元，${content.entries} 个词条，${content.words.size} 种音频读法。`,
    );
  } else {
    throw new Error("请使用 --help 查看词霸命令。");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === filename) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
