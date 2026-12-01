import { pronunciationWord, validateAliyunManifest } from "./aliyun-audio.js";
import { normalizeWord } from "./audio.js";

const levelIdPattern = /^grade[1-9][0-9]?-term[12]$/;
const unitIdPattern = /^u\d{2,3}$/;
const digestPattern = /^[a-f0-9]{64}$/;

function present(text, max = 500) {
  return typeof text === "string" && text.length <= max && Boolean(text.trim());
}

export function validateCibaCatalog(catalog) {
  if (catalog?.version !== 1 || !Array.isArray(catalog.levels))
    throw new Error("词霸目录版本或格式无效。");

  const levelIds = new Set();
  for (const level of catalog.levels) {
    if (
      !levelIdPattern.test(level?.id) ||
      !present(level.label, 50) ||
      levelIds.has(level.id) ||
      !Array.isArray(level.units)
    )
      throw new Error("词霸目录包含无效或重复的年级学期。");
    levelIds.add(level.id);
    const unitIds = new Set();
    for (const unit of level.units) {
      if (
        !unitIdPattern.test(unit?.id) ||
        !present(unit.title, 100) ||
        !digestPattern.test(unit.revision) ||
        unitIds.has(unit.id)
      )
        throw new Error("词霸目录包含无效或重复的单元。");
      unitIds.add(unit.id);
    }
  }
  return catalog;
}

export function cibaUnitFile(levelId, unit) {
  return `${levelId}/${unit.id}.${unit.revision}.json`;
}

export function cibaRecordingKey(entry) {
  if (entry.phonemes === undefined)
    return normalizeWord(entry.spoken ?? entry.english);
  const word = pronunciationWord(entry);
  const phonemes = entry.phonemes
    .toLowerCase()
    .replace(/[012]/g, (stress) => ["zero", "one", "two"][Number(stress)]);
  return `${word} phoneme ${phonemes}`;
}

export function validateCibaUnit(data, levelId, unit) {
  if (
    data?.version !== 1 ||
    data.levelId !== levelId ||
    data.id !== unit.id ||
    data.title !== unit.title ||
    data.revision !== unit.revision ||
    !digestPattern.test(data.revision)
  )
    throw new Error("单元版本与词霸目录不匹配，请刷新页面。");
  if (!Array.isArray(data.entries) || !data.entries.length)
    throw new Error("单元缺少词条。");

  const ids = new Set();
  for (const entry of data.entries) {
    if (
      !/^[wp]\d{3,}$/.test(entry?.id) ||
      ids.has(entry.id) ||
      !["word", "phrase"].includes(entry.section) ||
      !present(entry.english, 200) ||
      !present(entry.chinese) ||
      !Number.isSafeInteger(entry.page) ||
      entry.page < 1
    )
      throw new Error("单元词条的标识、页码或文字无效。");
    ids.add(entry.id);
    const spoken = entry.spoken ?? entry.english;
    if (
      !present(spoken, 100) ||
      !/^[a-z]+(?:[ '.-][a-z]+)*$/.test(normalizeWord(spoken))
    )
      throw new Error(`请校对 ${entry.id} 的朗读文本。`);
    if (cibaRecordingKey(entry).length > 100)
      throw new Error(`${entry.id} 的录音标识过长。`);
    if (
      !Array.isArray(entry.distractors) ||
      entry.distractors.length !== 3 ||
      entry.distractors.some((text) => !present(text))
    )
      throw new Error(`请为 ${entry.id} 准备三个干扰选项。`);
    const normalized = [entry.chinese, ...entry.distractors].map((text) =>
      text.normalize("NFKC").replace(/\s+/g, ""),
    );
    if (new Set(normalized).size !== 4)
      throw new Error(`${entry.id} 的选项重复。`);
  }
  return data;
}

export function validateCibaAudio(manifest) {
  validateAliyunManifest(manifest);
  if (
    manifest.version !== 2 ||
    manifest.voice !== "Luna_v3.1" ||
    manifest.rate !== 1
  )
    throw new Error("词霸音频需要使用 Luna 精品英音，语速为 1。");
  return manifest;
}
