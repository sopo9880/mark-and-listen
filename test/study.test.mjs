import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nextReview,
  isDue,
  daysUntil,
  ddayLabel,
  cleanStudy,
  currentLevel,
  weakParts,
  weakPractice,
  diagnosticSet,
  toeicSection,
  answeredToday,
} from "../public/lib/study.mjs";
import { blueprint, jlptBlueprint } from "../public/lib/exams.mjs";
import { EpisodeStore } from "../src/episode-store.mjs";
import { buildServer } from "../src/server.mjs";
import { askPrompt, parseAsk } from "../src/ask.mjs";

const DAY = 86400000;

test("wrong answers come back after 1, 3, 7 and 14 days; a miss starts again", () => {
  let r = nextReview(undefined, true, 0);
  assert.deepEqual([r.stage, r.due], [1, DAY]);
  r = nextReview(r, true, DAY);
  assert.equal(r.due, DAY + 3 * DAY);
  r = nextReview(r, true, 4 * DAY);
  r = nextReview(r, true, 11 * DAY);
  assert.equal(r.due, 25 * DAY);
  assert.equal(r.mastered, false);
  assert.equal(nextReview(r, true, 25 * DAY).mastered, true, "the 14-day review masters the note");
  const miss = nextReview(r, false, 25 * DAY);
  assert.deepEqual([miss.stage, miss.due], [0, 26 * DAY]);
  assert.equal(isDue({ due: null }), true);
  assert.equal(isDue({ due: 10 }, 5), false);
  assert.equal(isDue({ due: 1, mastered: true }, 5), false);
});

test("a current score can stand in for a diagnostic", () => {
  assert.deepEqual(
    cleanStudy({
      goals: {
        toeic: { current: { total: 785, at: 1 } },
        jlpt: { current: { level: "N2", total: 98, at: 1 } },
      },
    }).goals,
    {
      toeic: { date: null, target: null, current: { total: 785, lc: null, rc: null, at: 1 } },
      jlpt: { date: null, level: null, current: { level: "N2", total: 98, at: 1 } },
    },
  );
  assert.equal(cleanStudy({ goals: { toeic: { current: { lc: 600, rc: 300 } } } }).goals.toeic, undefined);
});

test("goals and D-day", () => {
  const now = new Date(2026, 11, 1, 23, 50);
  assert.equal(daysUntil("2026-12-11", now), 10);
  assert.equal(daysUntil("2026-12-01", now), 0);
  assert.equal(ddayLabel(10), "D-10");
  assert.equal(ddayLabel(0), "D-DAY");
  assert.equal(ddayLabel(-2), "D+2");
  assert.deepEqual(
    cleanStudy({
      space: "jlpt",
      goals: { toeic: { target: 853, date: "2027-01-10" }, jlpt: { level: "N9" }, nope: { target: 1 } },
    }),
    { space: "jlpt", goals: { toeic: { date: "2027-01-10", target: 855 } }, autoDaily: true },
  );
  assert.equal(cleanStudy({ space: "x" }).space, "all");
});

const toeicResult = (counts, correctParts, at) => {
  const e = { id: "e" + at, exam: "toeic", config: {}, groups: blueprint("toeic", counts), attempts: [] };
  const marks = {};
  for (const g of e.groups) {
    g.questions = Array.from({ length: g.count }, (_, i) => ({
      id: `${g.id}-q${i + 1}`,
      part: g.part,
      section: g.part <= 4 ? "LC" : "RC",
      question: "q",
      choices: ["a", "b", "c", "d"],
      answer: 0,
    }));
    for (const q of g.questions) marks[q.id] = correctParts.includes(g.part) ? 0 : 1;
  }
  return { e, a: { marks, submittedAt: at } };
};

test("current level pools recent attempts: TOEIC range, weakest parts and a practice set of them", () => {
  const results = [toeicResult({ 2: 10, 5: 15 }, [5], 1), toeicResult({ 2: 10, 5: 15, 7: 5 }, [5, 7], 2)];
  const lv = currentLevel(results, "toeic");
  assert.equal(lv.attempts, 2);
  assert.equal(lv.sections.LC.score, 25, "no LC answer right");
  assert.equal(lv.sections.RC.score, toeicSection("RC", 1));
  assert.ok(lv.sections.RC.low < lv.sections.RC.score);
  assert.equal(lv.total.score, 25 + toeicSection("RC", 1));
  assert.deepEqual(
    weakParts(lv).map((p) => p.part),
    [2],
    "parts already at 90% or more are not practised",
  );
  const body = weakPractice(lv);
  assert.deepEqual(body.counts, { 2: 10 });
  assert.ok(blueprint("toeic", body.counts).length > 0, "the set is a valid TOEIC layout");
  assert.equal(currentLevel(results, "jlpt"), null);
});

test("JLPT level, diagnostic and weak-type sets are valid episodes", async (t) => {
  const groups = jlptBlueprint("N4");
  const e = { id: "j", exam: "jlpt", config: { level: "N4" }, groups, attempts: [] };
  const marks = {};
  for (const g of groups) {
    g.questions = Array.from({ length: g.count }, (_, i) => ({
      id: `${g.id}-q${i + 1}`,
      part: g.part,
      section:
        g.kind === "quick" || g.kind === "task" || g.kind === "point" || g.kind === "utterance" ? "L" : "V",
      question: "q",
      choices: ["1", "2", "3", "4"],
      answer: 0,
    }));
    for (const q of g.questions) marks[q.id] = g.part === 1 || g.part === 3 ? 1 : 0;
  }
  const lv = currentLevel([{ e, a: { marks, submittedAt: 5 } }], "jlpt", { level: "N4" });
  assert.equal(lv.level, "N4");
  assert.equal(lv.covered, lv.of);
  assert.equal(typeof lv.estimate.passed, "boolean");
  const weak = weakPractice(lv);
  assert.deepEqual(weak.config.parts.slice(0, 2).sort(), [1, 3]);

  const root = await mkdtemp(join(tmpdir(), "ml-study-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await new EpisodeStore(root).init();
  const diag = diagnosticSet("jlpt", "N5");
  const made = await store.create(diag);
  assert.ok(made.groups.every((g) => g.count <= 2));
  assert.equal(new Set(made.groups.map((g) => g.part)).size, 14, "every 問題 of N5");
  const toeic = await store.create(diagnosticSet("toeic"));
  assert.equal(
    toeic.groups.reduce((n, g) => n + g.count, 0),
    21,
  );
  assert.equal(await store.create(weak).then((x) => x.config.level), "N4");
  assert.equal(
    answeredToday([{ a: { submittedAt: Date.now(), marks: { a: 1, b: 2 } } }], [{ last: Date.now() }]),
    3,
  );
});

test("server: study profile, review schedule in the notebook, and asking Codex about an item", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ml-study-srv-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const updater = { status: async () => ({ supported: false }), executable: async () => null };
  const asked = [];
  const codex = async ({ prompt }) => {
    if (prompt.includes("Learner's question")) {
      asked.push(prompt);
      return "```\n(B)는 시제가 맞지 않습니다.\n```";
    }
    if (prompt.includes("independently checking")) return JSON.stringify({ answers: [1] });
    return JSON.stringify({
      questions: [
        {
          question: "The report was _____ by Friday.",
          choices: ["complete", "completed", "completing", "completes"],
          answer: 1,
          explanation: "수동태",
        },
      ],
    });
  };
  const { server } = await buildServer({ root, updater, autoUpdate: false, codex });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const token = (await (await fetch(base + "/api/session")).json()).token;
  const post = async (path, data) => {
    const r = await fetch(base + "/api/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Mark-Session": token },
      body: JSON.stringify(data),
    });
    return { status: r.status, data: await r.json() };
  };
  const get = async (path) => (await fetch(base + "/api/" + path)).json();

  assert.deepEqual(await get("study"), { space: "all", goals: {}, autoDaily: true });
  await post("study", { space: "toeic" });
  await post("study", { goals: { toeic: { target: 850, date: "2027-01-10" } } });
  assert.deepEqual(await get("study"), {
    space: "toeic",
    goals: { toeic: { date: "2027-01-10", target: 850 } },
    autoDaily: true,
  });

  const { data: e } = await post("episodes", { exam: "toeic", counts: { 5: 1 } });
  let r;
  do r = await post("produce", { id: e.id });
  while (r.data.more);
  const q = r.data.episode.groups[0].questions[0];
  assert.equal(
    (await post("ask", { id: e.id, questionId: q.id, text: "왜요?" })).status,
    409,
    "only after the attempt",
  );
  const a = (await post("attempt/start", { id: e.id })).data;
  await post("attempt/action", { id: e.id, attemptId: a.id, action: { type: "begin" } });
  await post("attempt/action", {
    id: e.id,
    attemptId: a.id,
    action: { type: "mark", questionId: q.id, index: 0 },
  });
  await post("attempt/action", { id: e.id, attemptId: a.id, action: { type: "next" } });

  let [note] = (await get("notebook")).entries;
  assert.equal(note.stage, 0);
  assert.equal(note.due, null, "a new wrong answer is due now");
  const right = await post("notebook", { key: note.key, result: "correct" });
  assert.equal(right.data.review.stage, 1);
  [note] = (await get("notebook")).entries;
  assert.equal(note.stage, 1);
  assert.ok(note.due > Date.now() + 23 * 3600000);
  await post("notebook", { key: note.key, result: "wrong" });
  [note] = (await get("notebook")).entries;
  assert.equal(note.stage, 0);

  const ans = await post("ask", { id: e.id, questionId: q.id, text: "왜 (A)는 틀렸나요?" });
  assert.equal(ans.status, 200);
  assert.equal(ans.data.answer, "(B)는 시제가 맞지 않습니다.");
  assert.match(asked[0], /Key: B/);
  assert.match(asked[0], /왜 \(A\)는 틀렸나요\?/);
  const lib = await get("library");
  assert.equal(lib.episodes[0].asks[q.id][0].a, "(B)는 시제가 맞지 않습니다.");
  assert.equal((await post("ask", { id: e.id, questionId: q.id, text: "" })).status, 400);
});

test("ask prompt carries the material and earlier questions; empty answers are rejected", () => {
  const e = { exam: "jlpt", config: { level: "N3" }, groups: [] };
  const g = { part: 1, passages: [{ title: "お知らせ", body: "{明日|あした}は休みです。" }], questions: [] };
  const q = {
    part: 1,
    question: "__休み__",
    choices: ["やすみ", "あそび", "よみ", "のみ"],
    answer: 0,
    explanation: "휴일",
  };
  e.groups = [g];
  const p = askPrompt(e, g, q, "なぜ？", [{ q: "앞 질문", a: "앞 답" }]);
  assert.match(p, /明日は休みです/);
  assert.match(p, /Key: 1/);
  assert.match(p, /Q: 앞 질문/);
  assert.throws(() => parseAsk("  "), /빈 답변/);
});
