import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const file = new URL("../data/questions.json", import.meta.url);
const { title, publisher, rounds, sources, questions, practiceSets } = JSON.parse(await readFile(file, "utf8"));
const hasText = value => typeof value === "string" && value.trim().length > 0;
const isHttps = value => typeof value === "string" && URL.canParse(value)
  && new URL(value).protocol === "https:";
const validTypes = new Set(["single", "multiple", "boolean", "fill", "clue"]);
assert.ok(hasText(title) && hasText(publisher), "题库须有标题和发布来源");
assert.ok(Array.isArray(sources) && sources.length, "至少需要一个题目来源");
assert.ok(Array.isArray(questions) && questions.length, "至少需要一道题");
const counts = new Map();
const roundIds = new Set(rounds.map(round => round.id));
assert.deepEqual([...roundIds], ["required", "clue", "contest", "song", "film", "extra"]);
assert.equal(roundIds.size, rounds.length);
assert.ok(rounds.every(round => hasText(round.label) && hasText(round.guide)));
const sourceById = new Map();
for (const source of sources) {
  assert.match(source.id, /^[a-z]+(?:-[a-z]+)*$/);
  assert.ok(!counts.has(source.id), "重复的来源 ID " + source.id);
  assert.ok(roundIds.has(source.round) && hasText(source.pages), "来源须有有效的环节和页码 " + source.id);
  assert.ok(hasText(source.title) && hasText(source.topic) && hasText(source.document), "来源信息不全 " + source.id);
  counts.set(source.id, new Set());
  sourceById.set(source.id, source);
}

const ids = new Set();
const clueKinds = [];
const prompts = new Set();
const filmFollowUps = new Set();
for (const question of questions) {
  const { id, source, number, type, prompt, analysis, options, answer, fields, clues, references } = question;
  assert.equal(id, `2026-finals-${source}-${number}`);
  assert.ok(!ids.has(id), "题目 ID 重复 " + id);
  ids.add(id);
  assert.ok(validTypes.has(type) && hasText(prompt) && hasText(analysis), "题型、题干或解析有误 " + id);
  const numbers = counts.get(source);
  assert.ok(numbers && Number.isInteger(number) && number > 0 && !numbers.has(number), "来源或原题号有误 " + id);
  numbers.add(number);
  const round = sourceById.get(source).round;
  if (round === "contest" || source === "film-support") assert.equal(type, "single", id);
  if (question.previousType) {
    assert.equal(round, "contest", id);
    assert.ok(["fill", "multiple"].includes(question.previousType), id);
  }
  if (round === "film" && source !== "film-support") {
    assert.equal(type, "fill", id);
    assert.ok(hasText(question.followUp) && !filmFollowUps.has(question.followUp), id);
    filmFollowUps.add(question.followUp);
  }
  if (type === "clue") {
    assert.equal(round, "clue");
    assert.ok(Array.isArray(clues) && clues.length === 3 && clues.every(hasText));
    assert.equal(new Set(clues).size, clues.length);
    clueKinds.push(prompt);
  } else {
    assert.ok(!prompts.has(prompt), "重复题干 " + id);
    prompts.add(prompt);
  }

  if (type === "fill" || type === "clue") {
    assert.ok(Array.isArray(fields) && fields.length && fields.every(field =>
      hasText(field.label) && Array.isArray(field.accepted) && field.accepted.length
      && field.accepted.every(hasText)), "填空答案缺失 " + id);
  } else {
    assert.ok(Array.isArray(options) && options.length === (type === "boolean" ? 2 : 4)
      && new Set(options).size === options.length && options.every(hasText), "选项有误 " + id);
    assert.ok(Array.isArray(answer) && answer.length > 0 && (type === "multiple" || answer.length === 1)
      && new Set(answer).size === answer.length
      && answer.every(index => Number.isInteger(index) && index >= 0 && index < options.length),
    "答案有误 " + id);
  }
  assert.ok(Array.isArray(references) && references.length > 0 && references.every(reference =>
    hasText(reference.title) && isHttps(reference.url)), "参考来源有误 " + id);
}

for (const { id, count } of sources) {
  assert.equal(counts.get(id).size, count, "来源题数不一致 " + id);
  assert.ok(Array.from({ length: count }, (_, index) => index + 1).every(number => counts.get(id).has(number)));
}
assert.deepEqual(clueKinds.sort(), ["猜人物", "猜人物", "猜会议", "猜地点", "猜战役", "猜文章", "猜文艺作品", "猜篇名"].sort());
assert.deepEqual(sources.filter(source => source.round === "contest").map(source => source.count), [4, 4, 4, 4]);
assert.equal(counts.get("film-clips").size, 8);
assert.ok(counts.get("film-series").size >= 2);
assert.equal(counts.get("film-support").size, counts.get("film-clips").size + counts.get("film-series").size);
assert.deepEqual(filmFollowUps, new Set(questions.filter(q => q.source === "film-support").map(q => q.id)));
const questionById = new Map(questions.map(q => [q.id, q]));
assert.deepEqual(practiceSets.map(set => set.round), ["required", "clue"]);
for (const set of practiceSets) {
  assert.ok(hasText(set.guide));
  assert.equal(set.questions.length, set.round === "required" ? 13 : 8);
  assert.equal(new Set(set.questions).size, set.questions.length);
  const types = set.questions.map(id => {
    const question = questionById.get(id);
    assert.ok(question && sourceById.get(question.source).round === set.round, id);
    return question.type;
  });
  if (set.round === "required") assert.ok(types.every(type => type === "single" || type === "multiple"));
  else assert.deepEqual(types.sort(), ["clue", "clue", "clue", "clue", "single", "single", "single", "single"]);
}
console.log(`已检查 ${sources.length} 个来源及 ${questions.length} 道题。`);
