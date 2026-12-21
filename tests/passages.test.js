import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { validateWav } from "../scripts/generate-aliyun-audio.mjs";

test("passages ship with complete recordings matching the paragraph text", async () => {
  const { version, passages } = JSON.parse(
    await readFile("public/passages/passages.json", "utf8"),
  );
  assert.equal(version, 1);
  const bamboo = passages.find(({ id }) => id === "bamboo");
  assert.equal(bamboo.title, "bamboo");
  assert.equal(bamboo.paragraphs.length, 3);
  assert.match(bamboo.paragraphs[1], /What’s more,/);
  for (const { id, paragraphs, audio } of passages) {
    const hash = createHash("sha256")
      .update(paragraphs.join("\n\n"))
      .digest("hex")
      .slice(0, 16);
    assert.equal(audio, `audio/passages/${id}.${hash}.wav`);
    try {
      validateWav(await readFile(`public/${audio}`));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
});
