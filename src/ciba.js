import { BundledAudio } from "./audio.js";
import {
  cibaRecordingKey,
  cibaReviewEntries,
  cibaReviewLevel,
  cibaUnitFile,
  validateCibaCatalog,
  validateCibaUnit,
} from "./ciba-data.js";
import { validateCibaAudio } from "./aliyun-audio.js";
import { cibaClozeSession, cibaSession, cibaUnitReset } from "./ciba-client.js";

const content = document.getElementById("ciba-content");
let routeVersion = 0;
let audio;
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

function vocabularyResetControl(level, unit, isCurrent) {
  const session = cibaUnitReset(level.id, unit.id);
  const controls = element("div", "", "ciba-reset");
  const status = element("p");
  status.setAttribute("role", "status");
  let pendingRound;
  const clear = button("清空本单元背单词记录", async () => {
    clear.disabled = true;
    try {
      const round = pendingRound ?? (await session.currentRound());
      if (!isCurrent() || !controls.isConnected) return;
      if (
        !window.confirm(
          `即将永久清空 ${level.label} · ${unit.title} 的每日背单词练习历史，包括题目、作答和熟练度。确定清空吗？`,
        )
      )
        return;
      // A retry after an uncertain response must keep the original confirmation.
      pendingRound = round;
      status.textContent = "正在清空本单元背单词记录…";
      const { applied } = await session.clear(round);
      pendingRound = undefined;
      status.textContent = applied
        ? "本单元背单词记录已清空。"
        : "这次清空已处理，后续的练习记录已保留。";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      clear.disabled = false;
    }
  });
  controls.append(clear, status);
  return controls;
}

function wordSection(title, entries, start = 1) {
  const section = element("section", "", "ciba-words");
  // <ol start> gives each unit one continuous sequence across 词汇 and 重点短语.
  const list = element("ol");
  list.start = start;
  for (const entry of entries) {
    const item = element("li");
    const vocabulary = element("div");
    const english = element("strong", entry.english);
    english.lang = "en-GB";
    vocabulary.append(english);
    for (const { text, sense } of entry.ipa ?? []) {
      const label = element("div", "", "ciba-phonetic");
      const notation = element("span", `/${text}/`);
      notation.lang = "en-GB-fonipa";
      if (sense) label.append(element("span", `${sense} `));
      label.append(notation);
      vocabulary.append(label);
    }
    const row = element("div", "", "ciba-word-row");
    row.append(vocabulary, element("span", entry.chinese));
    item.append(row);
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

function practicePanel(host, session, batch, driver, isCurrent, loadNext) {
  const view = element("section");
  const panel = element("div");
  const switchStatus = element("p");
  switchStatus.setAttribute("role", "status");
  const isActive = () => isCurrent() && view.isConnected;
  let replacing = false;

  const next = button("下一批题", async () => {
    if (!isActive() || replacing) return;
    replacing = true;
    next.disabled = true;
    panel.inert = true;
    interrupt?.();
    interrupt = null;
    switchStatus.textContent = "正在抽取下一批题…";
    try {
      const updated = await loadNext(batch);
      if (isActive())
        practicePanel(host, session, updated, driver, isCurrent, loadNext);
    } catch (error) {
      if (!isActive()) return;
      if (error.code === "day_changed" || error.code === "practice_reset") {
        showBatchUnavailable(error.code);
        return;
      }
      replacing = false;
      next.disabled = false;
      panel.inert = false;
      switchStatus.textContent = error.message;
      showCurrent();
    }
  });
  next.classList.add("ciba-next-batch");
  view.append(panel, next, switchStatus);
  host.replaceChildren(view);

  function showBatchUnavailable(code) {
    const reset = code === "practice_reset";
    view.replaceChildren(
      element(
        "p",
        reset
          ? "本单元背单词记录已清空。"
          : "练习日期已更换，已提交的结果已保存。",
      ),
      button(reset ? "重新进入练习" : "进入今天的练习", () =>
        window.location.reload(),
      ),
    );
  }

  function showCurrent() {
    if (!isActive() || replacing) return;
    const index = batch.answers.length;
    const question = batch.questions[index];
    if (!question) {
      const correct = batch.answers.filter((answer) => answer.correct).length;
      panel.replaceChildren(
        element("h3", "本批练习已完成"),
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
    const questionIsActive = () =>
      isActive() && !replacing && continuation.isConnected;

    function showChoices() {
      interrupt = null;
      status.textContent = "";
      continuation.replaceChildren(
        element("p", question.english, "ciba-question"),
        chooseMeaning(question, async (choice) => {
          try {
            batch = await session.answer(batch, question.entryId, choice);
          } catch (error) {
            if (!questionIsActive()) return;
            if (error.code === "batch_changed") {
              view.replaceChildren(
                element("p", "此练习已切换到下一批题，已提交的结果已保存。"),
                button("进入当前批次", () => window.location.reload()),
              );
              return;
            }
            if (error.code !== "day_changed" && error.code !== "practice_reset")
              throw error;
            showBatchUnavailable(error.code);
            return;
          }
          if (!questionIsActive()) return;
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
      if (!questionIsActive()) return;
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
            if (!questionIsActive()) return;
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

async function loadUnit(level, reference) {
  return validateCibaUnit(
    await readJson(`ciba/${cibaUnitFile(level.id, reference)}`),
    level.id,
    reference,
  );
}

/** Both entry points use the same audio checks and daily batch records. */
async function preparePractice(lesson, unitKey, entries, isCurrent) {
  const review = unitKey[1] === "review";
  const session = cibaSession(unitKey, entries);
  const missingAudio = review
    ? "总复习的音频尚未齐备。"
    : "本单元的练习音频尚未齐备。";
  if (!entries.length) {
    lesson.append(element("p", "暂无可练习的词汇。"));
    return;
  }
  const availability = element("p", "正在检查练习音频…");
  availability.setAttribute("role", "status");
  const start = button(review ? "开始总复习" : "每日练习", null);
  start.disabled = true;
  lesson.append(start, availability);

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
      !entries.every((entry) =>
        driver.canPlay({ english: cibaRecordingKey(entry) }),
      )
    )
      throw new Error(missingAudio);

    function checkBatch(batch) {
      const remaining = batch.questions.slice(batch.answers.length);
      if (
        remaining.some(
          (question) =>
            !driver.canPlay({ english: question.audioKey ?? question.spoken }),
        )
      )
        throw new Error(
          "当前版本缺少今日练习所需录音。已保存的题目和进度可在恢复兼容版本后继续使用。",
        );
      return batch;
    }

    async function loadNext(batch) {
      await driver.unlock();
      if (!isCurrent()) return;
      return checkBatch(await session.next(batch));
    }

    start.onclick = async () => {
      start.disabled = true;
      try {
        // iPad requires audio activation in the click handler, before waiting on storage.
        await driver.unlock();
        const batch = await session.start();
        if (!isCurrent()) return;
        practicePanel(
          lesson,
          session,
          checkBatch(batch),
          driver,
          isCurrent,
          loadNext,
        );
      } catch (error) {
        availability.textContent = error.message;
        start.disabled = false;
      }
    };
    if (isCurrent()) {
      availability.textContent = "";
      start.disabled = false;
    }
  } catch {
    if (isCurrent()) availability.textContent = missingAudio;
  }
}

async function showUnit(level, reference, isCurrent) {
  const unit = await loadUnit(level, reference);
  if (!isCurrent()) return;
  const lesson = element("section", "", "ciba-practice");
  if (reference.cloze)
    lesson.append(
      link(
        "看句填空",
        `#${level.id}/${unit.id}/cloze`,
        "word-list-back ciba-cloze-link",
      ),
    );
  const words = unit.entries.filter(({ section }) => section === "word");
  const phrases = unit.entries.filter(({ section }) => section === "phrase");
  content.replaceChildren(
    link("返回单元选择", `#${level.id}`),
    element("h2", `${level.label} · ${unit.title}`),
    lesson,
    wordSection("词汇", words),
    wordSection("重点短语", phrases, words.length + 1),
  );
  const preparing = preparePractice(
    lesson,
    [level.id, unit.id],
    unit.entries,
    isCurrent,
  );
  lesson.append(vocabularyResetControl(level, unit, isCurrent));
  await preparing;
}

async function showCloze(level, unit, isCurrent) {
  const panel = element("section", "", "ciba-practice");
  const session = cibaClozeSession(level.id, unit.id);
  content.replaceChildren(
    link("返回单元词表", `#${level.id}/${unit.id}`),
    element("h2", `${unit.title} · 看句填空`),
    panel,
  );

  let batch;
  async function start() {
    panel.replaceChildren(element("p", "正在加载填空题…"));
    try {
      batch = await session.start();
      if (isCurrent()) showQuestion();
    } catch (error) {
      if (isCurrent())
        panel.replaceChildren(
          element("p", error.message),
          button("重试", start),
        );
    }
  }

  function showQuestion() {
    const { questions, answers } = batch;
    const question = questions[answers.length];
    if (!question) {
      const correct = answers.filter((answer) => answer.correct).length;
      panel.replaceChildren(
        element("h3", "本轮填空已完成"),
        element("p", `答对 ${correct} / ${questions.length} 题`),
      );
      return;
    }

    const heading = element(
      "h3",
      `第 ${answers.length + 1} / ${questions.length} 题`,
    );
    const form = element("form");
    const prompt = element("p", "", "ciba-question");
    prompt.lang = "en-GB";
    const [before, after] = question.prompt.split("___");
    const input = element("input", "", "ciba-cloze-input");
    input.type = "text";
    input.required = true;
    input.maxLength = 100;
    input.autocomplete = "off";
    input.autocapitalize = "none";
    input.spellcheck = false;
    input.setAttribute("autocorrect", "off");
    input.setAttribute("aria-label", "填写英文答案");
    prompt.append(before, input, after);
    const confirm = element("button", "提交答案", "ciba-action");
    confirm.type = "submit";
    const status = element("p");
    status.setAttribute("role", "status");
    form.append(prompt, confirm);
    panel.replaceChildren(
      heading,
      element("p", "用本单元的英文词或短语填空。"),
      form,
      status,
    );

    form.onsubmit = async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) {
        status.textContent = "请先填写英文答案。";
        return;
      }
      input.disabled = true;
      confirm.disabled = true;
      status.textContent = "正在保存答案…";
      try {
        batch = await session.answer(batch, question.entryId, text);
      } catch (error) {
        if (!isCurrent()) return;
        status.textContent = error.message;
        if (error.code === "day_changed" || error.code === "missing_batch") {
          form.replaceChildren(button("进入今天的练习", start));
          return;
        }
        input.disabled = false;
        confirm.disabled = false;
        return;
      }
      if (!isCurrent()) return;
      const index = answers.length;
      const { answer, translation, source } = batch.questions[index];
      const result = batch.answers[index];
      status.textContent = result.correct
        ? "回答正确"
        : `你的答案 · ${result.text}`;
      const sentence = element(
        "p",
        `${before}${answer}${after}`,
        "ciba-question",
      );
      sentence.lang = "en-GB";
      const next = button(
        batch.answers.length === questions.length ? "查看结果" : "下一题",
        showQuestion,
      );
      form.replaceWith(
        sentence,
        element("p", `参考答案 · ${answer}`),
        element("p", translation),
      );
      if (source) {
        const original = link(source.label, source.url);
        original.target = "_blank";
        original.rel = "noopener noreferrer";
        panel.append(original);
      }
      const actions = element("div");
      actions.append(next);
      panel.append(actions);
    };
  }

  await start();
}

/** Collect reviewed vocabulary in a stable order before opening the daily transaction. */
async function showReview(level, isCurrent) {
  const units = await Promise.all(
    level.units.map((unit) => loadUnit(level, unit)),
  );
  if (!isCurrent()) return;
  const entries = cibaReviewEntries(units);
  const lesson = element("section", "", "ciba-practice");
  content.replaceChildren(
    link("返回单元选择", `#${level.id}`),
    element("h2", `${level.label} · 总复习`),
    lesson,
  );
  await preparePractice(lesson, [level.id, "review"], entries, isCurrent);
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
    const [levelId, unitId, mode] = window.location.hash.slice(1).split("/");
    const level = levels.find(({ id }) => id === levelId);
    if (!level) {
      showLinks(
        "选择年级学期",
        levels.map(({ id, label }) => link(label, `#${id}`, "word-list-card")),
      );
      return;
    }
    const hasReview = level.id === cibaReviewLevel && level.units.length > 0;
    if (hasReview && unitId === "review") {
      await showReview(level, isCurrent);
      return;
    }
    const reference = level.units.find(({ id }) => id === unitId);
    if (!reference) {
      showLinks(
        `${level.label} · 选择单元`,
        [
          ...(hasReview
            ? [link("总复习", `#${level.id}/review`, "word-list-card")]
            : []),
          ...level.units.map(({ id, title }) =>
            link(title, `#${level.id}/${id}`, "word-list-card"),
          ),
        ],
        link("返回年级学期选择", "#"),
      );
      return;
    }
    if (mode === "cloze" && reference.cloze) {
      await showCloze(level, reference, isCurrent);
    } else {
      await showUnit(level, reference, isCurrent);
    }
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
