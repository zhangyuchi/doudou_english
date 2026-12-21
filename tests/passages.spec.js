import { test, expect } from "@playwright/test";

function silentWav(seconds = 15) {
  const sampleRate = 8000;
  const dataSize = sampleRate * 2 * seconds;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

const passageWav = silentWav();

test.beforeEach(async ({ page }) => {
  await page.route("**/audio/passages/*.wav", (route) => {
    const range = route.request().headers().range;
    const match = range?.match(/^bytes=(\d+)-(\d*)$/);
    const total = passageWav.length;
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
      const body = passageWav.subarray(start, end + 1);
      return route.fulfill({
        status: 206,
        contentType: "audio/wav",
        headers: {
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Content-Length": String(body.length),
        },
        body,
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "audio/wav",
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Length": String(total),
      },
      body: passageWav,
    });
  });
});

test("短文读完两秒后重复，停止后不再重播", async ({ page }) => {
  await page.addInitScript(() => {
    const proto = HTMLMediaElement.prototype;
    proto.play = function () {
      window.passagePlayer = this;
      window.passagePlays = (window.passagePlays || 0) + 1;
      return Promise.resolve();
    };
    proto.pause = function () {
      window.passagePaused = (window.passagePaused || 0) + 1;
    };
  });
  await page.goto("/");
  await page.getByRole("link", { name: /^听力练习/ }).click();
  await page.getByRole("button", { name: "bamboo" }).click();
  await expect(page.getByRole("heading", { name: "bamboo" })).toBeVisible();
  await expect(page.locator("article p")).toHaveCount(3);
  await page.clock.install();
  const start = page.getByRole("button", { name: "开始循环播放" });
  await start.click();
  await page.waitForFunction(() => window.passagePlays === 1);
  await expect(page.getByText(/第 1 遍/)).toBeVisible();
  await page.evaluate(() =>
    window.passagePlayer.dispatchEvent(new Event("ended")),
  );
  await page.clock.fastForward(2000);
  await expect(page.getByText(/第 2 遍/)).toBeVisible();
  await page.evaluate(() =>
    window.passagePlayer.dispatchEvent(new Event("ended")),
  );
  await page.getByRole("button", { name: "停止" }).click();
  await page.clock.fastForward(3000);
  await expect(start).toBeVisible();
  await expect(page.getByText(/第 3 遍/)).toHaveCount(0);
});

test("语速默认正常，切换慢速不换短文、不从头重播", async ({ page }) => {
  await page.addInitScript(() => {
    const proto = HTMLMediaElement.prototype;
    proto.play = function () {
      window.passagePlayer = this;
      window.passagePlays = (window.passagePlays || 0) + 1;
      return Promise.resolve();
    };
    proto.pause = function () {};
  });
  await page.goto("/?list=passages");
  await expect(
    page.getByRole("heading", { level: 1, name: "听力练习" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "bamboo" }).click();
  const normal = page.getByRole("button", { name: "正常" });
  const slow = page.getByRole("button", { name: "慢速" });
  await expect(normal).toHaveAttribute("aria-pressed", "true");
  await expect(slow).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "开始循环播放" }).click();
  await page.waitForFunction(
    () =>
      window.passagePlays === 1 &&
      window.passagePlayer.readyState >= 1 &&
      window.passagePlayer.duration >= 12,
  );
  await page.evaluate(() => {
    window.passagePlayer.currentTime = 12;
  });
  await slow.click();
  await expect(slow).toHaveAttribute("aria-pressed", "true");
  await expect(normal).toHaveAttribute("aria-pressed", "false");
  await expect(
    page.getByRole("heading", { level: 2, name: "bamboo" }),
  ).toBeVisible();
  await expect(page.getByText(/第 1 遍/)).toBeVisible();
  const state = await page.evaluate(() => ({
    plays: window.passagePlays,
    time: window.passagePlayer.currentTime,
    rate: window.passagePlayer.playbackRate,
    src: window.passagePlayer.src,
  }));
  expect(state.plays).toBe(1);
  expect(state.time).toBe(12);
  expect(state.rate).toBe(0.75);
  expect(state.src).toContain("bamboo");
  await page.getByRole("button", { name: "停止" }).click();
});
