import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validateRoute,
  advanceRoute,
  dailyPlan,
  skillStats,
  trapsFrom,
  routeCatalog,
  cleanFocus,
} from "../public/lib/route.mjs";
import { blueprint, jlptBlueprint, partsOf } from "../public/lib/exams.mjs";
import { toeicLines, parseGroup } from "../src/episode-content.mjs";
import { jlptPrompt } from "../src/jlpt-content.mjs";
import { routePrompt } from "../src/route.mjs";
import { buildServer } from "../src/server.mjs";

const raw = {
  summary: "Part 5 품사부터 잡고 실전으로 갑니다.",
  stages: [
    {
      title: "품사 기초",
      days: 5,
      difficulty: "easy",
      focus: [
        { part: 5, skill: "품사 자리", why: "정답률 40%" },
        { part: 9, skill: "x" },
      ],
      also: [2, 5, 7],
      exitPercent: 120,
    },
    { title: "청해 의도", days: 7, difficulty: "nope", focus: [{ part: 3, skill: "모르는 기술" }], also: [] },
    { title: "빈 단계", focus: [] },
  ],
};

test("a route from Codex is checked against the exam's parts and skills", () => {
  const r = validateRoute(raw, "toeic");
  assert.equal(r.stages.length, 2, "a stage without valid focus is dropped");
  assert.deepEqual(r.stages[0].focus, [{ part: 5, skill: "품사 자리", why: "정답률 40%" }]);
  assert.deepEqual(r.stages[0].also, [2, 7]);
  assert.equal(r.stages[0].exitPercent, 95);
  assert.equal(r.stages[1].difficulty, "medium");
  assert.equal(r.stages[1].focus[0].skill, null, "unknown skill → whole part");
  assert.throws(() => validateRoute({ stages: [] }, "toeic"), /형식/);
  assert.equal(routeCatalog("jlpt", "N5").length, 14);
});

const attempt = (counts, rightParts, at, skill = "품사 자리") => {
  const e = { id: "e" + at, exam: "toeic", config: {}, groups: blueprint("toeic", counts), attempts: [] };
  const marks = {};
  let k = 0;
  for (const g of e.groups) {
    g.questions = Array.from({ length: g.count }, (_, j) => ({
      id: `${g.id}-q${j + 1}`,
      part: g.part,
      section: g.part <= 4 ? "LC" : "RC",
      question: "q",
      choices: ["a", "b", "c", "d"],
      answer: 0,
      skill: g.part === 5 ? ((k + j) % 2 ? skill : "어휘") : null,
    }));
    for (const q of g.questions) marks[q.id] = rightParts.includes(g.part) || k++ % 2 === 0 ? 0 : 1;
  }
  return { e, a: { marks, submittedAt: at } };
};

test("stage progress, skill statistics, traps and today's short set", () => {
  const route = validateRoute(raw, "toeic");
  route.stageStartedAt = 1000;
  // 15 Part 5 questions, half right: below 95% → stays; when the days are over it moves on anyway.
  const results = [attempt({ 5: 15 }, [], 2000)];
  assert.equal(advanceRoute(route, results, 3000).current, 0);
  assert.equal(advanceRoute(route, results, 1000 + 5 * 86400000).current, 1);
  const perfect = [attempt({ 5: 15 }, [5], 2000)];
  const next = advanceRoute(
    { ...route, stages: route.stages.map((s) => ({ ...s, exitPercent: 80 })) },
    perfect,
    3000,
  );
  assert.equal(next.current, 1);
  assert.equal(next.lastAdvance, "reached");

  const stats = skillStats(results, "toeic");
  assert.equal(stats.parts[5].skills["품사 자리"].total, 7);
  assert.equal(stats.parts[5].skills["품사 자리"].correct, 0);
  assert.deepEqual(trapsFrom(stats)[5], ["품사 자리"]);

  const plan = dailyPlan(route, { minutes: 15, date: new Date(2026, 11, 2), traps: trapsFrom(stats) });
  assert.equal(plan.exam, "toeic");
  const n = Object.values(plan.counts).reduce((a, b) => a + b, 0);
  assert.ok(n >= 8 && n <= 14, `about 15 minutes of questions (${n})`);
  assert.ok(blueprint("toeic", plan.counts).length > 0, "a valid TOEIC layout");
  assert.deepEqual(plan.config.focus[5], { skill: "품사 자리", difficulty: "easy", traps: ["품사 자리"] });
  assert.equal(plan.config.daily, "2026-12-02");
  assert.match(plan.title, /오늘의 학습 · 품사 기초/);

  const j = validateRoute(
    {
      stages: [
        {
          title: "독해",
          focus: [{ part: 9, skill: "이유·원인" }, { part: 13 }],
          also: [1],
          difficulty: "easy",
        },
      ],
    },
    "jlpt",
    "N5",
  );
  const jp = dailyPlan(j, { minutes: 15 });
  const groups = jlptBlueprint("N5", jp.config.parts, jp.config.counts);
  assert.ok(groups.length >= 2);
  assert.ok(groups.every((g) => g.count >= 1));
});

test("generation prompts carry the skill list and the learner's focus; parsed questions keep the skill", () => {
  const e = {
    exam: "toeic",
    config: { focus: cleanFocus({ 5: { skill: "품사 자리", difficulty: "hard", traps: ["어휘"] } }) },
  };
  const g = { id: "p5-1", part: 5, count: 1, documents: 0 };
  const prompt = toeicLines(g, e).join(" ");
  assert.match(prompt, /"skill": exactly one of \["품사 자리"/);
  assert.match(prompt, /practising "품사 자리"/);
  assert.match(prompt, /harder than the real test/);
  assert.match(prompt, /falls? for: 어휘/);
  const parsed = parseGroup(
    {
      questions: [
        {
          question: "A _____ b.",
          choices: ["a", "b", "c", "d"],
          answer: 0,
          explanation: "x",
          skill: "품사 자리",
        },
      ],
    },
    g,
    e,
  );
  assert.equal(parsed.questions[0].skill, "품사 자리");
  const bad = parseGroup(
    {
      questions: [
        { question: "A _____ b.", choices: ["a", "b", "c", "d"], answer: 0, explanation: "x", skill: "?" },
      ],
    },
    g,
    e,
  );
  assert.equal(bad.questions[0].skill, null);
  const je = {
    exam: "jlpt",
    config: { level: "N5", focus: { 1: { skill: "훈독", difficulty: "easy", traps: [] } } },
  };
  const jg = jlptBlueprint("N5", [1])[0];
  assert.match(jlptPrompt(je, jg), /"skill": exactly one of \["음독","훈독"/);
  assert.match(jlptPrompt(je, jg), /practising "훈독"/);
  assert.ok(partsOf(je)[1]);
  assert.match(
    routePrompt({
      exam: "toeic",
      goal: { target: 850 },
      daysLeft: 30,
      minutes: 15,
      stats: { attempts: 0, parts: {} },
    }),
    /Goal: 850 points\. Days until the test: 30/,
  );
});

test("server: Codex designs the route, today's set is made once from it with its focus", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ml-route-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const updater = { status: async () => ({ supported: false }), executable: async () => null };
  const calls = [];
  const codex = async ({ prompt, effort }) => {
    calls.push({ prompt, effort });
    if (prompt.includes("personal study route")) return "```json\n" + JSON.stringify(raw) + "\n```";
    return "{}";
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
  assert.equal((await post("daily", { exam: "toeic" })).status, 409, "no route yet");
  await post("study", { goals: { toeic: { target: 850, minutes: 10 } } });
  assert.equal((await post("route", { exam: "toeic" })).status, 409, "check the level first");
  const saved = await post("study", {
    goals: { toeic: { target: 850, minutes: 10, current: { lc: 380, rc: 340 } } },
  });
  assert.deepEqual([saved.data.goals.toeic.current.total, saved.data.goals.toeic.current.lc], [720, 380]);
  const route = await post("route", { exam: "toeic" });
  assert.equal(route.status, 200);
  assert.equal(route.data.stages.length, 2);
  assert.equal(calls[0].effort, "low", "the light model designs the route");
  assert.match(calls[0].prompt, /Goal: 850 points/);
  assert.match(calls[0].prompt, /reported: 720 \(LC 380, RC 340\)/);
  assert.match(calls[0].prompt, /no practice record yet/);
  const routes = await (await fetch(base + "/api/routes")).json();
  assert.equal(routes.toeic.stages[0].title, "품사 기초");

  const first = await post("daily", { exam: "toeic", day: "2026-12-02" });
  assert.equal(first.status, 200);
  assert.equal(first.data.created, true);
  const e = first.data.episode;
  assert.equal(e.config.daily, "2026-12-02");
  assert.equal(e.config.focus[5].skill, "품사 자리");
  assert.ok(e.groups.reduce((n, g) => n + g.count, 0) <= 10, "a 10-minute set stays small");
  const again = await post("daily", { exam: "toeic", day: "2026-12-02" });
  assert.equal(again.data.created, false);
  assert.equal(again.data.episode.id, e.id);
});
