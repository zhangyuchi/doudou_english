import { normalizeWord } from "./audio.js";
import { cibaRecordingKey } from "./ciba-data.js";

const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function practiceDay(date = new Date()) {
  const parts = Object.fromEntries(
    dateFormatter.formatToParts(date).map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function practiceGroup(score) {
  if (score === undefined) return "stranger";
  return score === 3 ? "familiar" : "learning";
}

export function gradeCibaAnswer(score, correct) {
  if (correct) return Math.min(3, (score ?? 0) + 1);
  return score === 3 ? 2 : (score ?? 0);
}

function shuffle(items, random) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export function arrangeDailyQuestions(entries, progress, random = Math.random) {
  const groups = { stranger: [], learning: [], familiar: [] };
  const meanings = new Set();
  for (const entry of entries) {
    const key = JSON.stringify([
      normalizeWord(entry.english),
      entry.chinese.normalize("NFKC").trim(),
    ]);
    if (meanings.has(key)) continue;
    meanings.add(key);
    groups[practiceGroup(progress[entry.id])].push(entry);
  }
  const selected = [
    ...shuffle(groups.stranger, random).slice(0, 5),
    ...shuffle(groups.learning, random).slice(0, 4),
    ...shuffle(groups.familiar, random).slice(0, 1),
  ];
  return shuffle(selected, random).map((entry) => {
    const options = shuffle([entry.chinese, ...entry.distractors], random);
    return {
      entryId: entry.id,
      english: entry.english,
      audioKey: cibaRecordingKey(entry),
      chinese: entry.chinese,
      options,
      correctIndex: options.indexOf(entry.chinese),
    };
  });
}
