import test from "node:test";
import assert from "node:assert/strict";
import { validateCibaCatalog, validateCibaUnit } from "../src/ciba-data.js";
import {
  arrangeDailyQuestions,
  gradeCibaAnswer,
  practiceDay,
  practiceGroup,
} from "../src/ciba-practice.js";

const entries = Array.from({ length: 15 }, (_, index) => ({
  id: `w${String(index).padStart(3, "0")}`,
  english: `word ${index}`,
  chinese: `答案 ${index}`,
  distractors: ["干扰甲", "干扰乙", "干扰丙"],
}));

test("an untouched unit draws five unique questions with one shuffled answer each", () => {
  const questions = arrangeDailyQuestions(entries, {}, () => 0);
  assert.equal(questions.length, 5);
  assert.equal(new Set(questions.map((item) => item.entryId)).size, 5);
  for (const question of questions) {
    assert.equal(question.options.length, 4);
    assert.equal(question.options[question.correctIndex], question.chinese);
    assert.notEqual(question.correctIndex, 0);
  }
});

test("the three quotas use the available entries in each group independently", () => {
  const progress = Object.fromEntries(
    entries.slice(2).map(({ id }, index) => [id, index < 10 ? 0 : 3]),
  );
  const questions = arrangeDailyQuestions(entries, progress, () => 0.25);
  const count = Object.groupBy(questions, (item) =>
    practiceGroup(progress[item.entryId]),
  );
  assert.equal(count.stranger.length, 2);
  assert.equal(count.learning.length, 4);
  assert.equal(count.familiar.length, 1);
  assert.deepEqual(arrangeDailyQuestions([], progress), []);
});

test("an identical entry repeated in the printed word and phrase sections is drawn once", () => {
  const original = entries[0];
  const repeated = { ...original, id: "p001" };
  const differentSense = { ...original, id: "p002", chinese: "另一释义" };
  const questions = arrangeDailyQuestions(
    [original, repeated, differentSense],
    {},
    () => 0.5,
  );
  assert.deepEqual(
    new Set(questions.map((item) => item.entryId)),
    new Set([original.id, differentSense.id]),
  );
});

test("three cumulative successes promote an item and a familiar mistake leaves two", () => {
  assert.equal(gradeCibaAnswer(undefined, false), 0);
  assert.equal(gradeCibaAnswer(undefined, true), 1);
  assert.equal(gradeCibaAnswer(1, false), 1);
  assert.equal(gradeCibaAnswer(1, true), 2);
  assert.equal(practiceGroup(gradeCibaAnswer(2, true)), "familiar");
  assert.equal(gradeCibaAnswer(3, true), 3);
  assert.equal(gradeCibaAnswer(3, false), 2);
  assert.equal(practiceGroup(2), "learning");
});

test("practice dates roll over at midnight in Beijing", () => {
  assert.equal(practiceDay(new Date("2026-11-30T15:59:59Z")), "2026-11-30");
  assert.equal(practiceDay(new Date("2026-11-30T16:00:00Z")), "2026-12-01");
});

test("a unit validates against its catalog revision and preserves display text", () => {
  const reference = { id: "u01", title: "Unit 1", revision: "a".repeat(64) };
  const catalog = {
    version: 1,
    levels: [{ id: "grade7-term1", label: "初一上", units: [reference] }],
  };
  assert.equal(validateCibaCatalog(catalog), catalog);

  const unit = {
    ...reference,
    version: 1,
    levelId: "grade7-term1",
    entries: [
      {
        id: "p001",
        section: "phrase",
        english: "Time flies!",
        spoken: "Time flies",
        chinese: "时光飞逝",
        distractors: ["迟到", "等待", "提前"],
        page: 5,
      },
    ],
  };
  assert.equal(validateCibaUnit(unit, catalog.levels[0].id, reference), unit);
  assert.throws(
    () =>
      validateCibaUnit(
        { ...unit, revision: "b".repeat(64) },
        unit.levelId,
        reference,
      ),
    /版本/,
  );
  unit.entries[0].distractors[0] = "时光飞逝";
  assert.throws(() => validateCibaUnit(unit, unit.levelId, reference), /选项/);
});

const reviewPool = () => [
  ...entries,
  ...entries.map((entry) => ({
    ...entry,
    id: `u02/${entry.id}`,
    english: `second ${entry.english}`,
  })),
];

test("term review fills a twenty-word batch when all words are new", () => {
  const questions = arrangeDailyQuestions(
    reviewPool(),
    {},
    () => 0.5,
    "review",
  );
  assert.equal(questions.length, 20);
  assert.equal(new Set(questions.map(({ entryId }) => entryId)).size, 20);
  assert.equal(
    arrangeDailyQuestions(entries, {}, () => 0.5, "review").length,
    15,
  );
});

test("term review takes ten new, eight learning and two familiar items when available", () => {
  const pool = reviewPool();
  const progress = Object.fromEntries(
    pool.slice(12).map(({ id }, index) => [id, index < 10 ? 1 : 3]),
  );
  const questions = arrangeDailyQuestions(pool, progress, () => 0.5, "review");
  const groups = Object.groupBy(questions, ({ entryId }) =>
    practiceGroup(progress[entryId]),
  );
  assert.deepEqual(
    [groups.stranger?.length, groups.learning?.length, groups.familiar?.length],
    [10, 8, 2],
  );
});

test("unit data accept labelled British IPA and reject malformed transcriptions", () => {
  const unit = {
    id: "u01",
    title: "Unit 1",
    revision: "a".repeat(64),
    levelId: "grade7-term1",
    version: 1,
    entries: [
      {
        id: "w001",
        section: "word",
        english: "present",
        chinese: "礼物；呈现",
        page: 3,
        distractors: ["迟到", "等待", "提前"],
        ipa: [
          { text: "ˈprezənt", sense: "礼物" },
          { text: "prɪˈzent", sense: "呈现" },
        ],
      },
    ],
  };
  assert.equal(validateCibaUnit(unit, unit.levelId, unit), unit);
  unit.entries[0].ipa[0].text = "<script>";
  assert.throws(() => validateCibaUnit(unit, unit.levelId, unit), /音标/);
});

test("another batch prefers unused words in each group and in term review top-up", () => {
  const previous = new Set(entries.slice(0, 5).map(({ id }) => id));
  const progress = Object.fromEntries(
    entries.slice(0, 3).map(({ id }) => [id, 1]),
  );
  const unit = arrangeDailyQuestions(
    entries,
    progress,
    () => 0.5,
    "u01",
    previous,
  );
  assert.equal(unit.length, 8);
  assert.equal(
    unit.filter(
      ({ entryId }) => progress[entryId] === undefined && previous.has(entryId),
    ).length,
    0,
  );
  const pool = reviewPool();
  const firstReview = new Set(pool.slice(0, 8).map(({ id }) => id));
  const review = arrangeDailyQuestions(
    pool,
    {},
    () => 0.5,
    "review",
    firstReview,
  );
  assert.equal(review.length, 20);
  assert.equal(
    review.filter(({ entryId }) => firstReview.has(entryId)).length,
    0,
  );
});
