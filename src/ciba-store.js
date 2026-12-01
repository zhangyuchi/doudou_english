import { practiceDay } from "./ciba-practice.js";
import {
  drawCibaBatch,
  gradeCibaBatch,
  requireCibaBatch,
} from "./ciba-session.js";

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

/** Resolve and update the active batch without taking the first batch away from older pages. */
function changeDailyBatch(database, unitKey, day, apply) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(
      ["batches", "progress"],
      "readwrite",
    );
    const batches = transaction.objectStore("batches");
    const progress = transaction.objectStore("progress");
    const batchKey = [...unitKey, day];
    const readFirst = batches.get(batchKey);
    const readProgress = progress.get(unitKey);
    let result, failure;

    // Queue the active-round lookup inside the IndexedDB callback to keep the transaction open.
    readProgress.onsuccess = () => {
      const first = readFirst.result;
      const activeRound = first?.activeRound ?? 0;

      function save(active) {
        try {
          if (activeRound && !active) throw new Error("当前练习批次记录缺失。");
          const change = apply(active, readProgress.result ?? {});
          if (change.batch) {
            const round = change.batch.round ?? 0;
            if (round) {
              batches.put(change.batch, [...batchKey, round]);
              if (round !== activeRound)
                batches.put({ ...first, activeRound: round }, batchKey);
            } else {
              batches.put(change.batch, batchKey);
            }
          }
          if (change.progress) progress.put(change.progress, unitKey);
          result = change.result;
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      }

      if (activeRound) {
        const readActive = batches.get([...batchKey, activeRound]);
        readActive.onsuccess = () => save(readActive.result);
      } else {
        save(first);
      }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () =>
      reject(failure ?? transaction.error ?? new Error("练习保存失败。"));
  });
}

/** Reuse the saved batch for this practice scope and Beijing date, if present. */
export function startCibaPractice(
  database,
  unitKey,
  entries,
  day = practiceDay(),
) {
  return changeDailyBatch(database, unitKey, day, (existing, progress) => {
    if (existing) return { result: existing };
    const batch = drawCibaBatch(day, unitKey[1], entries, progress);
    return { batch, result: batch };
  });
}

/** Archive the displayed batch and adopt a racing tab's replacement if it won. */
export function nextCibaBatch(database, unitKey, entries, previous) {
  const { day } = previous;
  return changeDailyBatch(database, unitKey, day, (active, progress) => {
    requireCibaBatch(active, day);
    if ((active.round ?? 0) !== (previous.round ?? 0))
      return { result: active };
    const batch = drawCibaBatch(day, unitKey[1], entries, progress, active);
    return { batch, result: batch };
  });
}

/** Apply the first answer for this question in the active batch. */
export function submitCibaAnswer(
  database,
  unitKey,
  day,
  entryId,
  choice,
  round = 0,
) {
  return changeDailyBatch(database, unitKey, day, (batch, progress) => {
    requireCibaBatch(batch, day);
    const changed = gradeCibaBatch(batch, progress, { round, entryId, choice });
    return changed ? { batch, progress, result: batch } : { result: batch };
  });
}
