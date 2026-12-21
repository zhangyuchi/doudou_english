import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { premiumModel } from "../src/aliyun-audio.js";
import {
  atomicWrite,
  downloadPremiumAudio,
  validateWav,
} from "./generate-aliyun-audio.mjs";

const {
  values: { execute },
} = parseArgs({ options: { execute: { type: "boolean" } } });
const root = new URL("../public/", import.meta.url);
const manifest = fileURLToPath(new URL("passages/passages.json", root));
const catalog = JSON.parse(await readFile(manifest, "utf8"));
if (catalog.version !== 1 || !Array.isArray(catalog.passages))
  throw new Error("短文清单格式错误。");
const ids = new Set();
const nonempty = (value) => typeof value === "string" && value.trim();
for (const { id, title, paragraphs } of catalog.passages) {
  if (
    !nonempty(id) ||
    !/^[a-z0-9][a-z0-9-]*$/.test(id) ||
    ids.has(id) ||
    !nonempty(title) ||
    !Array.isArray(paragraphs) ||
    !paragraphs.length ||
    !paragraphs.every(nonempty)
  )
    throw new Error("请检查短文 ID、标题、段落及 ID 是否重复。");
  ids.add(id);
}

async function synthesize(text) {
  const env = process.env;
  if (
    !env.DASHSCOPE_API_KEY ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(env.DASHSCOPE_WORKSPACE_ID || "")
  )
    throw new Error(
      "请在 .env.local 配置北京地域 DASHSCOPE_API_KEY 和 DASHSCOPE_WORKSPACE_ID。",
    );
  try {
    const { bytes } = await downloadPremiumAudio({
      word: text,
      configuration: {
        model: premiumModel,
        voice: "Luna_v3.1",
        rate: 1,
        sampleRate: 24000,
      },
      env,
      fetcher: fetch,
      timeout: 120000,
    });
    // Long responses can use streaming WAV sizes even after the OSS download completes.
    if (
      bytes.length > 44 &&
      bytes.toString("ascii", 36, 40) === "data" &&
      bytes.readUInt32LE(4) === 0x7fffffbf &&
      bytes.readUInt32LE(40) === 0x7fffff9b
    ) {
      bytes.writeUInt32LE(bytes.length - 8, 4);
      bytes.writeUInt32LE(bytes.length - 44, 40);
    }
    validateWav(bytes);
    return bytes;
  } catch {
    throw new Error(
      "精品英音生成或下载失败，请检查网络、凭证、文本长度和额度。",
    );
  }
}

if (!execute) console.log("仅预览，不调用接口或写入文件。");
let changed = false;
for (const passage of catalog.passages) {
  const text = passage.paragraphs.join("\n\n");
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 16);
  const audio = `audio/passages/${passage.id}.${hash}.wav`;
  const path = fileURLToPath(new URL(audio, root));
  let missing = false;
  try {
    validateWav(await readFile(path));
  } catch (error) {
    if (error.code && error.code !== "ENOENT") throw error;
    missing = true;
  }
  console.log(
    `${missing ? "生成" : passage.audio === audio ? "跳过" : "复用"}：${audio}`,
  );
  if (!execute) continue;
  if (missing) {
    await mkdir(new URL("audio/passages/", root), { recursive: true });
    await atomicWrite(path, await synthesize(text));
  }
  if (passage.audio !== audio) {
    passage.audio = audio;
    changed = true;
  }
}
if (changed)
  await atomicWrite(manifest, JSON.stringify(catalog, null, 2) + "\n");
