import {
  arrangeDailyQuestions,
  gradeCibaAnswer,
  practiceDay,
} from "./ciba-practice.js";

/** A practice error that the client can handle without inferring from its text. */
export class CibaPracticeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Draw a batch from current proficiency and, on rotation, prefer different words. */
export function drawCibaBatch(day, scope, entries, progress, previous) {
  return {
    day,
    round: previous ? (previous.round ?? 0) + 1 : 0,
    questions: arrangeDailyQuestions(
      entries,
      progress,
      Math.random,
      scope,
      previous && new Set(previous.questions.map(({ entryId }) => entryId)),
    ),
    answers: [],
  };
}

/** A rotation or submission must operate on an existing batch on the server's current date. */
export function requireCibaBatch(batch, day, today = practiceDay()) {
  if (day !== today)
    throw new CibaPracticeError(
      "day_changed",
      "练习日期已更换，请进入今天的练习。",
    );
  if (!batch)
    throw new CibaPracticeError(
      "missing_batch",
      "未找到本次练习，请重新进入。",
    );
}

/** Grade the first valid option for the current question, within the caller's storage transaction. */
export function gradeCibaBatch(batch, progress, { round, entryId, choice }) {
  if ((batch.round ?? 0) !== round)
    throw new CibaPracticeError(
      "batch_changed",
      "练习批次已更新，请重新进入。",
    );
  if (batch.answers.some((answer) => answer.entryId === entryId)) return false;
  const question = batch.questions[batch.answers.length];
  if (
    question?.entryId !== entryId ||
    !Number.isInteger(choice) ||
    choice < 0 ||
    choice >= question.options.length
  )
    throw new CibaPracticeError("invalid_answer", "请选择当前词条的一个释义。");

  const correct = choice === question.correctIndex;
  batch.answers.push({ entryId, choice, correct });
  progress[entryId] = gradeCibaAnswer(progress[entryId], correct);
  return true;
}

function normalizeClozeAnswer(value) {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

export function gradeCibaCloze(batch, { round, entryId, text }) {
  if (batch.round !== round)
    throw new CibaPracticeError(
      "batch_changed",
      "练习批次已更新，请重新进入。",
    );
  if (batch.answers.some((answer) => answer.entryId === entryId)) return false;
  const question = batch.questions[batch.answers.length];
  if (
    question?.entryId !== entryId ||
    typeof text !== "string" ||
    !text.trim() ||
    text.length > 100
  )
    throw new CibaPracticeError("invalid_answer", "请填写当前句子的英文答案。");
  const correct = [question.answer, ...(question.alternatives ?? [])].some(
    (answer) => normalizeClozeAnswer(answer) === normalizeClozeAnswer(text),
  );
  batch.answers.push({ entryId, text: text.trim(), correct });
  return true;
}

export function visibleCibaCloze(batch) {
  return {
    ...batch,
    questions: batch.questions.map((question, index) => {
      if (index < batch.answers.length) return question;
      const { entryId, prompt } = question;
      return { entryId, prompt };
    }),
  };
}
