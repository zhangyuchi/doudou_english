import { BundledAudio } from "./audio.js";
import {
  cibaRecordingKey,
  cibaUnitFile,
  validateCibaAudio,
  validateCibaCatalog,
  validateCibaUnit,
} from "./ciba-data.js";
import {
  openCibaStore,
  startCibaPractice,
  submitCibaAnswer,
} from "./ciba-store.js";
import { practiceDay } from "./ciba-practice.js";

const content = document.getElementById("ciba-content");
let routeVersion = 0;
let audio;
let database;
let interrupt;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function link(text, hash, className = "word-list-back") {
  const node = element("a", text, className);
  node.href = hash;
  return node;
}

function button(text, click) {
  const node = element("button", text, "ciba-action");
  node.type = "button";
  node.onclick = click;
  return node;
}

async function readJson(path, optional = false) {
  const url = new URL(`${import.meta.env.BASE_URL}${path}`, document.baseURI);
  const response = await fetch(url, { cache: "no-store" });
  if (
    optional &&
    (response.status === 404 ||
      response.headers.get("content-type")?.includes("text/html"))
  )
    return null;
  if (!response.ok) throw new Error("词霸资源暂时无法加载，请刷新重试。");
  return response.json();
}

function showMessage(text) {
  content.replaceChildren(element("p", text, "word-list-empty"));
}

function showLinks(title, links, back) {
  const cards = element("div", "", "word-list-options");
  cards.append(...links);
  content.replaceChildren(element("h2", title), cards);
  if (back) content.prepend(back);
}

function wordSection(title, entries) {
  const section = element("section", "", "ciba-words");
  const list = element("ul");
  for (const entry of entries) {
    const item = element("li");
    item.append(
      element("strong", entry.english),
      element("span", entry.chinese),
    );
    list.append(item);
  }
  section.append(element("h3", `${title}（${entries.length}）`), list);
  return section;
}

function chooseMeaning(question, submit) {
  const form = element("form");
  const options = element("fieldset", "", "ciba-options");
  options.append(element("legend", "选择中文释义"));
  question.options.forEach((option, index) => {
    const label = element("label");
    const choice = element("input");
    choice.type = "radio";
    choice.name = "choice";
    choice.value = String(index);
    choice.required = true;
    label.append(choice, element("span", option));
    options.append(label);
  });
  const confirm = element("button", "提交答案", "ciba-action");
  const status = element("p");
  status.setAttribute("role", "status");
  form.append(options, confirm, status);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const choice = new FormData(form).get("choice");
    if (choice === null) return;
    options.disabled = true;
    confirm.disabled = true;
    try {
      await submit(Number(choice));
    } catch (error) {
      status.textContent = error.message;
      options.disabled = false;
      confirm.disabled = false;
    }
  };
  return form;
}

function practicePanel(host, unitKey, batch, driver, isCurrent) {
  const panel = element("section");
  host.replaceChildren(panel);

  function showExpired() {
    panel.replaceChildren(
      element("p", "练习日期已更换，已提交的结果已保存。"),
      button("进入今天的练习", () => window.location.reload()),
    );
  }

  function showCurrent() {
    if (!isCurrent()) return;
    if (batch.day !== practiceDay()) {
      showExpired();
      return;
    }
    const index = batch.answers.length;
    const question = batch.questions[index];
    if (!question) {
      const correct = batch.answers.filter((answer) => answer.correct).length;
      panel.replaceChildren(
        element("h3", "今日练习已完成"),
        element("p", `答对 ${correct} / ${batch.questions.length} 题`),
      );
      return;
    }

    const heading = element(
      "h3",
      `第 ${index + 1} / ${batch.questions.length} 题`,
    );
    const status = element("p");
    status.setAttribute("role", "status");
    const continuation = element("div");
    panel.replaceChildren(heading, status, continuation);
    let completed = 0;

    function showChoices() {
      interrupt = null;
      status.textContent = "";
      continuation.replaceChildren(
        element("p", question.english, "ciba-question"),
        chooseMeaning(question, async (choice) => {
          try {
            batch = await submitCibaAnswer(
              database,
              unitKey,
              batch.day,
              question.entryId,
              choice,
            );
          } catch (error) {
            if (!isCurrent()) return;
            if (batch.day === practiceDay()) throw error;
            showExpired();
            return;
          }
          if (!isCurrent()) return;
          const answer = batch.answers.find(
            ({ entryId }) => entryId === question.entryId,
          );
          status.textContent = answer.correct ? "回答正确" : "回答错误";
          continuation.replaceChildren(
            element("p", question.english, "ciba-question"),
            element("p", `正确释义 · ${question.chinese}`),
            button(
              batch.answers.length === batch.questions.length
                ? "查看结果"
                : "下一词",
              showCurrent,
            ),
          );
        }),
      );
    }

    function playNext() {
      if (!isCurrent()) return;
      if (completed === 3) {
        showChoices();
        return;
      }
      status.textContent = `正在播放第 ${completed + 1} 遍，共三遍`;
      continuation.replaceChildren();
      interrupt = () => {
        driver.cancel();
        status.textContent = "播放已暂停";
        continuation.replaceChildren(button("继续播放", playNext));
      };
      driver.play(
        { english: question.audioKey ?? question.spoken },
        {
          onend() {
            completed++;
            playNext();
          },
          onerror(error) {
            if (!isCurrent()) return;
            interrupt = null;
            status.textContent = error.message;
            continuation.replaceChildren(button("重试播放", playNext));
          },
        },
      );
    }
    playNext();
  }
  showCurrent();
}

async function showUnit(level, reference, isCurrent) {
  const unit = validateCibaUnit(
    await readJson(`ciba/${cibaUnitFile(level.id, reference)}`),
    level.id,
    reference,
  );
  if (!isCurrent()) return;
  const lesson = element("section", "", "ciba-practice");
  const availability = element("p", "正在检查练习音频…");
  availability.setAttribute("role", "status");
  const start = button("每日练习", null);
  start.disabled = true;
  lesson.append(start, availability);
  content.replaceChildren(
    link("返回单元选择", `#${level.id}`),
    element("h2", `${level.label} · ${unit.title}`),
    lesson,
    wordSection(
      "词汇",
      unit.entries.filter(({ section }) => section === "word"),
    ),
    wordSection(
      "重点短语",
      unit.entries.filter(({ section }) => section === "phrase"),
    ),
  );

  try {
    const manifest = validateCibaAudio(
      await readJson("audio/ciba/manifest.json"),
    );
    if (!isCurrent()) return;
    const baseURL = new URL(
      `${import.meta.env.BASE_URL}audio/ciba/`,
      document.baseURI,
    ).href;
    const driver = new BundledAudio({ catalog: manifest.entries, baseURL });
    audio = driver;
    if (
      !unit.entries.every((entry) =>
        driver.canPlay({ english: cibaRecordingKey(entry) }),
      )
    )
      throw new Error("本单元的练习音频尚未齐备。");
    const unitKey = [level.id, unit.id];
    start.onclick = async () => {
      start.disabled = true;
      try {
        // iPad requires audio activation in the click handler, before waiting on storage.
        await driver.unlock();
        database ??= await openCibaStore();
        const batch = await startCibaPractice(database, unitKey, unit.entries);
        if (!isCurrent()) return;
        const remaining = batch.questions.slice(batch.answers.length);
        if (
          !remaining.every((question) =>
            driver.canPlay({ english: question.audioKey ?? question.spoken }),
          )
        )
          throw new Error(
            "当前版本缺少今日练习所需录音。已保存的题目和进度可在恢复兼容版本后继续使用。",
          );
        practicePanel(lesson, unitKey, batch, driver, isCurrent);
      } catch (error) {
        availability.textContent = error.message;
        start.disabled = false;
      }
    };
    availability.textContent = "";
    start.disabled = false;
  } catch {
    if (isCurrent()) availability.textContent = "本单元的练习音频尚未齐备。";
  }
}

async function render() {
  const version = ++routeVersion;
  const isCurrent = () => routeVersion === version;
  audio?.cancel();
  interrupt = null;
  showMessage("正在加载词表…");
  try {
    const data = await readJson("ciba/catalog.json", true);
    if (!isCurrent()) return;
    if (!data) {
      showMessage("暂无词条");
      return;
    }
    const { levels } = validateCibaCatalog(data);
    const [levelId, unitId] = window.location.hash.slice(1).split("/");
    const level = levels.find(({ id }) => id === levelId);
    if (!level) {
      showLinks(
        "选择年级学期",
        levels.map(({ id, label }) => link(label, `#${id}`, "word-list-card")),
      );
      return;
    }
    const reference = level.units.find(({ id }) => id === unitId);
    if (!reference) {
      showLinks(
        `${level.label} · 选择单元`,
        level.units.map(({ id, title }) =>
          link(title, `#${level.id}/${id}`, "word-list-card"),
        ),
        link("返回年级学期选择", "#"),
      );
      return;
    }
    await showUnit(level, reference, isCurrent);
  } catch (error) {
    if (!isCurrent()) return;
    showMessage(error.message);
    content.prepend(link("返回年级学期选择", "#"));
  }
}

window.addEventListener("hashchange", render);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) interrupt?.();
});
window.addEventListener("pagehide", () => interrupt?.());
await render();
