// Study management shared by the server and the UI: spaced review of wrong answers, the per-exam "current
// level" estimate pooled from recent attempts, and the weak-type practice set.
import { EXAMS, partsOf } from "./exams.mjs";
import { scoreAttempt } from "./scoring.mjs";
import { jlptEstimate, jlptMondai, JLPT_LEVELS } from "./jlpt.mjs";
import { OPIC_GRADES } from "./opic.mjs";

/** OPIc: the latest estimated grade over all speaking tests (with earlier tries). */
export function opicLevel(episodes) {
  const evals = episodes
    .filter((e) => e.exam === "opic")
    .flatMap((e) => [...(e.speakingHistory ?? []), e.speaking].filter((s) => s?.evaluation))
    .map((s) => s.evaluation)
    .sort((a, b) => b.at - a.at);
  if (!evals.length) return null;
  return {
    exam: "opic",
    grade: evals[0].grade,
    attempts: evals.length,
    answered: evals.length,
    history: evals.map((x) => x.grade),
  };
}

const DAY = 86400000;
/** Review intervals after each correct retry: 1, 3, 7, 14 days; passing the 14-day review masters the item. */
export const REVIEW_DAYS = [1, 3, 7, 14];

/** Next schedule for a wrong-answer note after a retry. `prev` is {stage, due} or undefined. */
export function nextReview(prev, correct, now = Date.now()) {
  if (!correct) return { stage: 0, due: now + DAY, last: now, mastered: false };
  const stage = (prev?.stage ?? 0) + 1;
  if (stage > REVIEW_DAYS.length) return { stage, due: null, last: now, mastered: true };
  return { stage, due: now + REVIEW_DAYS[stage - 1] * DAY, last: now, mastered: false };
}

/** A note is due when it has never been retried or its review date has come. */
export const isDue = (n, now = Date.now()) => !n.mastered && (n.due == null || n.due <= now);

/** Days left until an exam date ("YYYY-MM-DD", local). Negative after the date. */
export function daysUntil(date, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  if (!m) return null;
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / DAY);
}

export const ddayLabel = (n) => (n == null ? "" : n > 0 ? `D-${n}` : n === 0 ? "D-DAY" : `D+${-n}`);

/** Validates the study profile saved by the UI: the chosen space and one goal per exam. */
export function cleanStudy(input = {}) {
  const space = input.space === "all" || EXAMS[input.space] ? input.space : "all";
  const goals = {};
  for (const [id, g] of Object.entries(input.goals ?? {})) {
    if (!EXAMS[id] || !g || typeof g !== "object") continue;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(g.date ?? "") ? g.date : null;
    const out = { date };
    if (id === "toeic") {
      const t = Number(g.target);
      out.target = Number.isInteger(t) && t >= 10 && t <= 990 ? Math.round(t / 5) * 5 : null;
    }
    if (id === "jlpt") out.level = JLPT_LEVELS.includes(g.level) ? g.level : null;
    if (id === "opic") out.target = OPIC_GRADES.includes(g.target) ? g.target : null;
    if (id === "cbt") {
      const t = Number(g.target);
      out.target = Number.isFinite(t) && t > 0 && t <= 100 ? Math.round(t) : null;
    }
    const minutes = Number(g.minutes);
    if ([10, 15, 20, 30].includes(minutes)) out.minutes = minutes;
    const current = cleanCurrent(id, g.current);
    if (current) out.current = current;
    if (out.date || out.target || out.level || out.minutes || out.current) goals[id] = out;
  }
  return { space, goals, autoDaily: input.autoDaily !== false };
}

/**
 * A score the learner entered instead of taking a diagnostic. TOEIC: LC/RC (5–495) or a total (10–990);
 * JLPT: the level and its total (0–180) from a real or practice test.
 */
export function cleanCurrent(id, c) {
  if (!c || typeof c !== "object") return null;
  const num = (v, lo, hi) => {
    const n = Number(v);
    return v !== "" && v != null && Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n) : null;
  };
  const at = Number.isFinite(Number(c.at)) ? Number(c.at) : Date.now();
  if (id === "toeic") {
    const lc = num(c.lc, 5, 495),
      rc = num(c.rc, 5, 495);
    const total = lc != null && rc != null ? lc + rc : num(c.total, 10, 990);
    return total == null ? null : { total, lc, rc, at };
  }
  if (id === "jlpt") {
    const level = JLPT_LEVELS.includes(c.level) ? c.level : null;
    const total = num(c.total, 0, 180);
    return level && total != null ? { level, total, at } : null;
  }
  return null;
}

/** Text for a self-reported score. */
export function currentText(id, c) {
  if (!c) return "";
  if (id === "toeic") return c.lc != null ? `${c.total}점 (LC ${c.lc} · RC ${c.rc})` : `${c.total}점`;
  return `${c.level} ${c.total}/180`;
}

const ROUND5 = (x) => Math.round(x / 5) * 5;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
/**
 * Rough TOEIC section conversion from the share of correct answers. Listening is usually converted more
 * generously than Reading at the same raw score; real tables vary by form, so this is shown as a range.
 */
export function toeicSection(section, share) {
  const raw = share * 100;
  const score = section === "LC" ? 5 * raw + 25 : 5 * raw - 10;
  return clamp(ROUND5(score), 5, 495);
}

/** Finished attempts of one exam (newest first) with their graded rows. */
function recentRows(results, examId, filter = () => true, limit = 5) {
  return results
    .filter((r) => r.e.exam === examId && filter(r.e))
    .sort((a, b) => b.a.submittedAt - a.a.submittedAt)
    .slice(0, limit)
    .map((r) => ({ ...r, rows: scoreAttempt(r.e, r.a.marks).rows }));
}

function byPart(list) {
  const parts = new Map();
  for (const { e, rows } of list)
    for (const row of rows) {
      const p = parts.get(row.part) ?? { part: row.part, label: null, correct: 0, total: 0, kind: null };
      const info = partsOf(e)[row.part];
      p.label ??= info?.label;
      p.ko ??= info?.ko;
      p.kind ??= info?.kind;
      p.total++;
      if (row.correct) p.correct++;
      parts.set(row.part, p);
    }
  return [...parts.values()].map((p) => ({ ...p, percent: Math.round((p.correct / p.total) * 100) }));
}

/**
 * "Current level" for one exam from the last five finished attempts, pooled question by question.
 * TOEIC: estimated LC/RC/total with a range that narrows as more questions are answered.
 * JLPT: the estimated sectional scores for one level (the goal level, else the latest one practised).
 */
export function currentLevel(results, examId, goal = null) {
  if (examId === "jlpt") {
    const levels = results
      .filter((r) => r.e.exam === "jlpt")
      .sort((a, b) => b.a.submittedAt - a.a.submittedAt);
    const level = goal?.level ?? levels[0]?.e.config?.level;
    if (!level) return null;
    const list = recentRows(results, "jlpt", (e) => e.config?.level === level);
    if (!list.length) return { exam: "jlpt", level, attempts: 0, answered: 0, parts: [] };
    const rows = list.flatMap((x) => x.rows);
    const parts = Object.fromEntries(jlptMondai(level).map((m) => [m.part, m]));
    const covered = new Set(rows.map((r) => r.part)).size;
    // Pass/fail only once every 問題 of the level has been answered at least once.
    const est = jlptEstimate(level, rows, parts, covered === jlptMondai(level).length);
    return {
      exam: "jlpt",
      level,
      attempts: list.length,
      answered: rows.length,
      estimate: est,
      covered,
      of: jlptMondai(level).length,
      parts: byPart(list),
    };
  }
  const list = recentRows(results, examId);
  if (!list.length) return null;
  const rows = list.flatMap((x) => x.rows);
  const out = { exam: examId, attempts: list.length, answered: rows.length, parts: byPart(list) };
  if (examId === "toeic") {
    const sec = {};
    for (const id of ["LC", "RC"]) {
      const r = rows.filter((x) => x.section === id);
      if (!r.length) continue;
      const share = r.filter((x) => x.correct).length / r.length;
      // ±: wide for a handful of questions, about ±25 after a full section's worth.
      const margin = clamp(ROUND5(250 / Math.sqrt(r.length)), 20, 90);
      const score = toeicSection(id, share);
      sec[id] = {
        score,
        low: clamp(score - margin, 5, 495),
        high: clamp(score + margin, 5, 495),
        answered: r.length,
      };
    }
    out.sections = sec;
    if (sec.LC && sec.RC)
      out.total = {
        score: sec.LC.score + sec.RC.score,
        low: sec.LC.low + sec.RC.low,
        high: sec.LC.high + sec.RC.high,
      };
  } else {
    out.percent = Math.round((rows.filter((x) => x.correct).length / rows.length) * 100);
  }
  return out;
}

/** The weakest question types (at least 3 answered, below 90%), lowest accuracy first. */
export function weakParts(level, n = 3) {
  return (level?.parts ?? [])
    .filter((p) => p.total >= 3 && p.percent < 90)
    .sort((a, b) => a.percent - b.percent || b.total - a.total)
    .slice(0, n);
}

/** Question counts for a short TOEIC practice set of the given parts (whole sets for Part 3/4/6/7). */
const TOEIC_PRACTICE = { 1: 6, 2: 10, 3: 6, 4: 6, 5: 15, 6: 8, 7: 10 };

/** Body for POST /api/episodes that makes a practice set of the weakest types, or null when there is no data. */
export function weakPractice(level, title = null) {
  const weak = weakParts(level, level?.exam === "jlpt" ? 3 : 2);
  if (!weak.length) return null;
  const date = `${new Date().getMonth() + 1}월 ${new Date().getDate()}일`;
  if (level.exam === "toeic")
    return {
      exam: "toeic",
      title: title ?? `약점 연습 · Part ${weak.map((p) => p.part).join("·")} ${date}`,
      counts: Object.fromEntries(weak.map((p) => [p.part, TOEIC_PRACTICE[p.part]])),
    };
  if (level.exam === "jlpt")
    return {
      exam: "jlpt",
      title: title ?? `JLPT ${level.level} 약점 연습 ${date}`,
      config: { level: level.level, parts: weak.map((p) => p.part) },
    };
  return null;
}

/** A short diagnostic set: two or three questions of every type, so the current-level card has data at once. */
export function diagnosticSet(examId, level = "N3") {
  const date = `${new Date().getMonth() + 1}월 ${new Date().getDate()}일`;
  if (examId === "toeic")
    return {
      exam: "toeic",
      title: `TOEIC 진단 테스트 ${date}`,
      counts: { 1: 2, 2: 3, 3: 3, 4: 3, 5: 4, 6: 4, 7: 2 },
    };
  if (examId === "jlpt") {
    const counts = Object.fromEntries(jlptMondai(level).map((m) => [m.part, Math.min(2, m.count)]));
    return { exam: "jlpt", title: `JLPT ${level} 진단 테스트 ${date}`, config: { level, counts } };
  }
  return null;
}

/** Questions answered today: finished or running attempts' marks plus notebook retries. */
export function answeredToday(results, notes = [], now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  let n = 0;
  for (const r of results) if ((r.a.submittedAt ?? 0) >= start) n += Object.keys(r.a.marks ?? {}).length;
  for (const x of notes) if ((x.last ?? 0) >= start) n++;
  return n;
}
