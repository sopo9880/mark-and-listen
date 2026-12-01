// Learning routes: Codex (light model) designs stages toward the goal; the app runs them day by day with
// rules — today's short set, stage progress, and the focus that goes into question generation.
import { EXAMS, questionsOf } from "./exams.mjs";
import { scoreAttempt } from "./scoring.mjs";
import { jlptMondai, JLPT_LEVELS } from "./jlpt.mjs";
import { TOEIC_SKILLS, JLPT_SKILLS } from "./skills.mjs";

export const DIFFICULTY = ["easy", "medium", "hard"];
export const DAILY_MINUTES = [10, 15, 20, 30];
/** About how many questions fit in a minute of practice (listening sets take longer than paper items). */
const PER_MINUTE = { toeic: 0.75, jlpt: 0.7 };

/** Parts (TOEIC Part / JLPT 問題) of an exam, with their labels and skill lists, as the route designer sees them. */
export function routeCatalog(examId, level = null) {
  if (examId === "toeic")
    return Object.entries(EXAMS.toeic.parts).map(([p, info]) => ({
      part: Number(p),
      label: `Part ${p} ${info.label}`,
      section: info.section,
      skills: TOEIC_SKILLS[p] ?? [],
    }));
  if (examId === "jlpt" && JLPT_LEVELS.includes(level))
    return jlptMondai(level).map((m) => ({
      part: m.part,
      label: `${m.section} ${m.label} (${m.ko})`,
      section: m.section,
      skills: JLPT_SKILLS[m.kind] ?? [],
    }));
  return [];
}

const SECTION_SHORT = { LK: "言語知識・読解", V: "文字・語彙", G: "文法・読解", L: "聴解" };
/** Short name of a part as the learner knows it: "Part 5", "聴解 問題3". */
export function partShort(examId, level, part) {
  if (examId === "toeic") return `Part ${part}`;
  const m = JLPT_LEVELS.includes(level) ? jlptMondai(level)[part - 1] : null;
  return m ? `${SECTION_SHORT[m.section]} 問題${m.no}` : `問題 ${part}`;
}

/** Accuracy by part and by part+skill over the learner's recent attempts of one exam (and level). */
export function skillStats(results, examId, level = null, limit = 10) {
  const list = results
    .filter((r) => r.e.exam === examId && (!level || r.e.config?.level === level))
    .sort((a, b) => b.a.submittedAt - a.a.submittedAt)
    .slice(0, limit);
  const parts = {};
  for (const { e, a } of list) {
    const qs = new Map(questionsOf(e).map((q) => [q.id, q]));
    for (const row of scoreAttempt(e, a.marks).rows) {
      const q = qs.get(row.id);
      const p = (parts[row.part] ??= { correct: 0, total: 0, skills: {} });
      p.total++;
      if (row.correct) p.correct++;
      if (q?.skill) {
        const s = (p.skills[q.skill] ??= { correct: 0, total: 0 });
        s.total++;
        if (row.correct) s.correct++;
      }
    }
  }
  return { attempts: list.length, parts };
}

const pct = (x) => (x.total ? Math.round((x.correct / x.total) * 100) : null);

/** Validates a route Codex designed. Unknown parts/skills are dropped; a route without usable stages is rejected. */
export function validateRoute(raw, examId, level = null) {
  const catalog = routeCatalog(examId, level);
  const byPart = new Map(catalog.map((c) => [c.part, c]));
  const text = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
  const stages = (Array.isArray(raw?.stages) ? raw.stages : []).slice(0, 6).flatMap((s) => {
    const focus = (Array.isArray(s?.focus) ? s.focus : [])
      .map((f) => {
        const c = byPart.get(Number(f?.part));
        if (!c) return null;
        return {
          part: c.part,
          skill: c.skills.includes(f.skill) ? f.skill : null,
          why: text(f.why, 160),
        };
      })
      .filter(Boolean)
      .slice(0, 3);
    if (!focus.length) return [];
    const also = (Array.isArray(s.also) ? s.also : [])
      .map(Number)
      .filter((p) => byPart.has(p) && !focus.some((f) => f.part === p));
    const days = Number(s.days);
    const exit = Number(s.exitPercent);
    return [
      {
        title: text(s.title, 40) || "학습 단계",
        days: Number.isInteger(days) && days >= 1 && days <= 60 ? days : 7,
        focus,
        also: [...new Set(also)].slice(0, 3),
        difficulty: DIFFICULTY.includes(s.difficulty) ? s.difficulty : "medium",
        exitPercent: Number.isFinite(exit) ? Math.min(95, Math.max(50, Math.round(exit))) : 75,
      },
    ];
  });
  if (!stages.length) throw Error("학습 루트 형식 오류");
  return {
    exam: examId,
    level: examId === "jlpt" ? level : null,
    summary: text(raw.summary, 400),
    stages,
    current: 0,
    stageStartedAt: Date.now(),
    createdAt: Date.now(),
  };
}

/**
 * Moves to the next stage when the current stage's focus parts reached the exit accuracy over at least
 * 12 questions answered since the stage started, or when its planned days are over.
 */
export function advanceRoute(route, results, now = Date.now()) {
  if (!route || route.current >= route.stages.length - 1) return route;
  const stage = route.stages[route.current];
  const since = results.filter(
    (r) =>
      r.e.exam === route.exam &&
      r.a.submittedAt >= route.stageStartedAt &&
      (!route.level || r.e.config?.level === route.level),
  );
  const focusParts = new Set(stage.focus.map((f) => f.part));
  let correct = 0,
    total = 0;
  for (const r of since)
    for (const row of scoreAttempt(r.e, r.a.marks).rows)
      if (focusParts.has(row.part)) {
        total++;
        if (row.correct) correct++;
      }
  const reached = total >= 12 && (correct / total) * 100 >= stage.exitPercent;
  const timeUp = now - route.stageStartedAt >= stage.days * 86400000;
  if (!reached && !timeUp) return route;
  return {
    ...route,
    current: route.current + 1,
    stageStartedAt: now,
    lastAdvance: reached ? "reached" : "time",
  };
}

const UNIT = { 1: 1, 2: 1, 3: 3, 4: 3, 5: 1, 6: 4, 7: 2 };

/** Adds `n` questions of a TOEIC part, in whole sets; Part 7 needs at least two. */
function addToeic(counts, part, n) {
  const unit = UNIT[part];
  let add = Math.max(unit, Math.round(n / unit) * unit);
  if (part === 7 && (counts[7] ?? 0) + add === 1) add = 2;
  counts[part] = Math.min(EXAMS.toeic.parts[part].count, (counts[part] ?? 0) + add);
}

/**
 * Today's short set from the route's current stage: about 70% focus parts, the rest one "also" part that
 * rotates by day, so other skills do not fade. Returns the POST /api/episodes body (with the generation focus).
 */
export function dailyPlan(route, { minutes = 15, date = new Date(), traps = {} } = {}) {
  const stage = route.stages[route.current] ?? route.stages[0];
  const budget = Math.max(6, Math.round(minutes * (PER_MINUTE[route.exam] ?? 0.7)));
  const dayNo = Math.floor(date.getTime() / 86400000);
  const focusShare = Math.round(budget * (stage.also.length ? 0.7 : 1));
  const per = Math.max(1, Math.round(focusShare / stage.focus.length));
  const extra = stage.also.length ? stage.also[dayNo % stage.also.length] : null;
  const focus = {};
  for (const f of stage.focus)
    focus[f.part] = {
      skill: f.skill,
      difficulty: stage.difficulty,
      traps: (traps[f.part] ?? []).slice(0, 3),
    };
  const label = `${date.getMonth() + 1}월 ${date.getDate()}일`;
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const title = `${label} 오늘의 학습 · ${stage.title}`;
  if (route.exam === "toeic") {
    const counts = {};
    for (const f of stage.focus) addToeic(counts, f.part, per);
    if (extra) addToeic(counts, extra, budget - focusShare);
    return { exam: "toeic", title, counts, config: { focus, daily: day } };
  }
  const mondai = Object.fromEntries(jlptMondai(route.level).map((m) => [m.part, m]));
  const counts = {};
  const add = (part, n) => {
    const m = mondai[part];
    // Reading 問題 come as whole passages: at least one passage's worth of questions.
    const min = m.docs ? Math.min(m.per, m.count) : 1;
    counts[part] = Math.min(m.count, Math.max(min, (counts[part] ?? 0) + n));
  };
  for (const f of stage.focus) add(f.part, per);
  if (extra) add(extra, budget - focusShare);
  return {
    exam: "jlpt",
    title,
    config: { level: route.level, parts: Object.keys(counts).map(Number), counts, focus, daily: day },
  };
}

/** The skills a learner misses most in each part, used as "traps" for the next set. */
export function trapsFrom(stats) {
  const out = {};
  for (const [part, p] of Object.entries(stats.parts))
    out[part] = Object.entries(p.skills)
      .filter(([, s]) => s.total >= 2 && pct(s) < 70)
      .sort((a, b) => pct(a[1]) - pct(b[1]))
      .map(([skill]) => skill);
  return out;
}

/** Plain summary of the stats for the route prompt and the UI. */
export function statsLines(stats, catalog) {
  return catalog
    .map((c) => {
      const p = stats.parts[c.part];
      if (!p) return `${c.label}: 기록 없음`;
      const skills = Object.entries(p.skills)
        .map(([k, s]) => `${k} ${pct(s)}%(${s.total})`)
        .join(", ");
      return `${c.label}: ${pct(p)}% (${p.total}문항)${skills ? " · " + skills : ""}`;
    })
    .join("\n");
}

/** Generation focus stored on an episode (config.focus): per part, a skill, a difficulty and trap skills. */
export function cleanFocus(input) {
  if (!input || typeof input !== "object") return null;
  const out = {};
  for (const [part, f] of Object.entries(input)) {
    if (!/^\d{1,2}$/.test(part) || !f || typeof f !== "object") continue;
    out[part] = {
      skill: typeof f.skill === "string" ? f.skill.slice(0, 40) : null,
      difficulty: DIFFICULTY.includes(f.difficulty) ? f.difficulty : null,
      traps: (Array.isArray(f.traps) ? f.traps : [])
        .filter((t) => typeof t === "string")
        .map((t) => t.slice(0, 40))
        .slice(0, 3),
    };
  }
  return Object.keys(out).length ? out : null;
}

export const isDay = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
