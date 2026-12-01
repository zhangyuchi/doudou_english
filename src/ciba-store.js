import {
  arrangeDailyQuestions,
  gradeCibaAnswer,
  practiceDay,
} from "./ciba-practice.js";

export function openCibaStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("doudou-ciba", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("batches");
      request.result.createObjectStore("progress");
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

function changeDailyBatch(database, unitKey, day, apply) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(
      ["batches", "progress"],
      "readwrite",
    );
    const batches = transaction.objectStore("batches");
    const progress = transaction.objectStore("progress");
    const batchKey = [...unitKey, day];
    const readBatch = batches.get(batchKey);
    const readProgress = progress.get(unitKey);
    let result, failure;

    // Both reads and any writes share the same short transaction across tabs.
    readProgress.onsuccess = () => {
      try {
        const currentProgress = readProgress.result ?? {};
        const change = apply(readBatch.result, currentProgress);
        if (change.batch) batches.put(change.batch, batchKey);
        if (change.progress) progress.put(change.progress, unitKey);
        result = change.result;
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () =>
      reject(failure ?? transaction.error ?? new Error("练习保存失败。"));
  });
}

export function startCibaPractice(
  database,
  unitKey,
  entries,
  day = practiceDay(),
) {
  return changeDailyBatch(database, unitKey, day, (existing, progress) => {
    if (existing) return { result: existing };
    const batch = {
      day,
      questions: arrangeDailyQuestions(entries, progress),
      answers: [],
    };
    return { batch, result: batch };
  });
}

export function submitCibaAnswer(database, unitKey, day, entryId, choice) {
  return changeDailyBatch(database, unitKey, day, (batch, progress) => {
    if (day !== practiceDay())
      throw new Error("练习日期已更换，请进入今天的练习。");
    if (!batch) throw new Error("未找到本次练习，请重新进入单元。");
    if (batch.answers.some((answer) => answer.entryId === entryId))
      return { result: batch };

    const question = batch.questions[batch.answers.length];
    if (
      question?.entryId !== entryId ||
      !Number.isInteger(choice) ||
      choice < 0 ||
      choice >= question.options.length
    )
      throw new Error("请选择当前词条的一个释义。");

    const correct = choice === question.correctIndex;
    batch.answers.push({ entryId, choice, correct });
    progress[entryId] = gradeCibaAnswer(progress[entryId], correct);
    return { batch, progress, result: batch };
  });
}
