// Exam hall registry shared by the local server and the browser UI.
// Raw scores only: no exam in this file claims an official scaled score (JLPT shows a labelled estimate).
import { jlptParts, jlptSections, jlptBlueprint, JLPT_GAPS, JLPT_LEVELS } from "./jlpt.mjs";

export const LETTERS = ["A", "B", "C", "D", "E"];
export const SCHEMA = 2;

const toeicParts = {
  1: { section: "LC", count: 6, unit: 1, choices: 4, label: "사진 묘사" },
  2: { section: "LC", count: 25, unit: 1, choices: 3, label: "질의 응답" },
  3: { section: "LC", count: 39, unit: 3, choices: 4, label: "짧은 대화" },
  4: { section: "LC", count: 30, unit: 3, choices: 4, label: "짧은 담화" },
  5: { section: "RC", count: 30, unit: 1, choices: 4, label: "단문 빈칸 채우기" },
  6: { section: "RC", count: 16, unit: 4, choices: 4, label: "장문 빈칸 채우기" },
  7: { section: "RC", count: 54, unit: 1, choices: 4, label: "독해" },
};

export const EXAMS = {
  toeic: {
    id: "toeic",
    name: "TOEIC",
    hall: "TOEIC관",
    tagline: "Listening & Reading · Part 1–7",
    description: "LC 100 + RC 100 전체 회차부터 파트별 연습까지. Live 낭독 음원으로 실전처럼 듣습니다.",
    language: "en",
    sections: {
      LC: { label: "Listening", fullSeconds: 2700, fullCount: 100, audio: true },
      RC: { label: "Reading", fullSeconds: 4500, fullCount: 100, audio: false },
    },
    parts: toeicParts,
  },
  jlpt: {
    id: "jlpt",
    name: "JLPT",
    hall: "JLPT관",
    tagline: "日本語能力試験 · N1–N5",
    description:
      "레벨별 실제 문제 구성(問題1…)과 시간으로 언어지식·독해·청해 회차를 만듭니다. 청해는 Live 낭독, 그림 문제는 내장 일러스트를 씁니다.",
    language: "ja",
    levels: JLPT_LEVELS,
    // Per level; examOf(episode) fills in the level's sections and 問題.
    sections: jlptSections("N3"),
    parts: null,
  },
  opic: {
    id: "opic",
    name: "OPIc",
    hall: "OPIc관",
    tagline: "영어 말하기 · 인터뷰형",
    description:
      "서베이와 난이도로 맞춤 질문을 만들고, 면접관 음성으로 묻고 내 답을 녹음합니다. 끝나면 전사와 추정 등급·피드백을 받습니다.",
    language: "en",
    sections: { S: { label: "Speaking", fullSeconds: 40 * 60, fullCount: 15, audio: true } },
    parts: { 1: { section: "S", count: 15, unit: 1, choices: 0, label: "Speaking" } },
  },
  cbt: {
    id: "cbt",
    name: "객관식 CBT",
    hall: "객관식 시험관",
    tagline: "기사·자격증 필기 · 과목 직접 구성",
    description:
      "과목과 문항 수를 정하면 AI가 한국어 객관식 회차를 만듭니다. 과목별 과락과 평균 합격 기준을 적용합니다.",
    language: "ko",
    sections: { CBT: { label: "필기", audio: false } },
    parts: null,
    // Not offered in the app for now; the engine stays so episodes and tests keep working.
    hidden: true,
  },
};

export const CBT_PRESETS = [
  {
    id: "mech-engineer",
    name: "일반기계기사 필기",
    minutes: 150,
    subjects: ["재료역학", "기계열역학", "기계유체역학", "기계재료 및 유압기기", "기계제도 및 기계설계"],
  },
  {
    id: "info-engineer",
    name: "정보처리기사 필기",
    minutes: 150,
    subjects: [
      "소프트웨어 설계",
      "소프트웨어 개발",
      "데이터베이스 구축",
      "프로그래밍 언어 활용",
      "정보시스템 구축관리",
    ],
  },
  { id: "custom", name: "직접 구성", minutes: 60, subjects: ["과목 1"] },
];

export const KTS_PASS = { subjectMin: 40, averageMin: 60 };
const GROUP_SIZE_CBT = 5;

const jlptViews = new Map();
export function examOf(episode) {
  const exam = EXAMS[episode?.exam];
  if (!exam) throw Error("지원하지 않는 시험관입니다.");
  if (exam.id === "jlpt") {
    const level = JLPT_LEVELS.includes(episode.config?.level) ? episode.config.level : "N3";
    if (!jlptViews.has(level))
      jlptViews.set(level, { ...exam, sections: jlptSections(level), parts: jlptParts(level), level });
    return jlptViews.get(level);
  }
  return exam;
}

/** Per-part metadata for an episode: TOEIC parts are fixed, CBT parts are the episode's subjects. */
export function partsOf(episode) {
  const exam = examOf(episode);
  if (exam.parts) return exam.parts;
  const choices = episode.config?.choices ?? 4;
  return Object.fromEntries(
    (episode.config?.subjects ?? []).map((s, i) => [
      i + 1,
      { section: "CBT", count: s.count, unit: 1, choices, label: s.name },
    ]),
  );
}
export const partLabel = (episode, part) => {
  const p = partsOf(episode)[part];
  if (episode.exam === "jlpt") return p ? `${p.label} · ${p.ko}` : `問題 ${part}`;
  return episode.exam === "toeic" ? `Part ${part} · ${p?.label ?? ""}` : (p?.label ?? `과목 ${part}`);
};
export const sectionOf = (episode, group) => partsOf(episode)[group.part]?.section ?? "RC";
export const sectionIds = (episode) => Object.keys(examOf(episode).sections);
export const isAudioGroup = (episode, group) => !!examOf(episode).sections[sectionOf(episode, group)]?.audio;

export function blueprint(examId, counts) {
  const exam = EXAMS[examId];
  if (!exam || !exam.parts) throw Error("지원하지 않는 시험관입니다.");
  const result = [];
  for (const [key, raw] of Object.entries(counts ?? {})) {
    const part = Number(key),
      spec = exam.parts[part],
      n = Number(raw);
    if (!spec || !Number.isInteger(n) || n < 0 || n > spec.count || n % spec.unit || (part === 7 && n === 1))
      throw Error(
        "문항 수와 묶음 크기를 확인하세요. Part 3·4는 3개, Part 6은 4개 단위입니다. Part 7은 2개 이상입니다.",
      );
    let sizes = Array(n / spec.unit).fill(spec.unit);
    if (part === 7) {
      sizes = n === 54 ? [...Array(9).fill(3), 2, 5, 5, 5, 5, 5] : [];
      let left = n === 54 ? 0 : n;
      while (left) {
        const size = left <= 5 ? left : left === 6 ? 3 : 5;
        sizes.push(size);
        left -= size;
      }
    }
    sizes.forEach((count, i) =>
      result.push({
        id: `p${part}-${i + 1}`,
        part,
        count,
        documents:
          part === 7 ? (n === 54 ? (i < 10 ? 1 : i < 12 ? 2 : 3) : count >= 5 ? 2 : 1) : part === 6 ? 1 : 0,
        status: "pending",
      }),
    );
  }
  if (!result.length) throw Error("문항을 선택하세요.");
  return result;
}

const cleanText = (value, max) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f]/g, " ")
    .trim()
    .slice(0, max);

/** Validates a CBT configuration from the create form and returns a normalized copy. */
export function cbtConfig(input = {}) {
  const subjects = Array.isArray(input.subjects) ? input.subjects : [];
  if (!subjects.length || subjects.length > 8) throw Error("과목을 1~8개로 구성하세요.");
  const normalized = subjects.map((s, i) => {
    const name = cleanText(s?.name, 40);
    const count = Number(s?.count);
    if (!name) throw Error(`${i + 1}번째 과목 이름을 입력하세요.`);
    if (!Number.isInteger(count) || count < 1 || count > 60) throw Error(`${name}: 문항 수는 1~60개입니다.`);
    return { name, count, topics: cleanText(s?.topics, 300) };
  });
  const total = normalized.reduce((n, s) => n + s.count, 0);
  if (total > 200) throw Error("한 회차는 최대 200문항입니다.");
  const choices = Number(input.choices ?? 4);
  if (![4, 5].includes(choices)) throw Error("선택지는 4지 또는 5지입니다.");
  const minutes = Number(input.minutes ?? Math.round(total * 1.5));
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 300) throw Error("시험 시간은 1~300분입니다.");
  const level = ["기초", "실전", "심화"].includes(input.level) ? input.level : "실전";
  const passRule = input.passRule === "none" ? null : KTS_PASS;
  return { subjects: normalized, choices, minutes, level, passRule };
}

export function cbtBlueprint(config) {
  const groups = [];
  config.subjects.forEach((subject, index) => {
    let left = subject.count,
      n = 0;
    while (left > 0) {
      const count = Math.min(GROUP_SIZE_CBT, left);
      groups.push({ id: `s${index + 1}-${++n}`, part: index + 1, count, documents: 0, status: "pending" });
      left -= count;
    }
  });
  return groups;
}

/** Brings episodes written by 0.1.x (schema 1) up to the current shape without losing attempts. */
export function migrateEpisode(e) {
  if (!e || e.kind !== "episode") return e;
  if ((e.schema ?? 1) < SCHEMA) {
    e.schema = SCHEMA;
    e.exam ??= "toeic";
  }
  e.config ??= {};
  e.attempts ??= [];
  for (const g of e.groups ?? []) {
    g.segments ??= [];
    for (const q of g.questions ?? []) q.section ??= sectionOf(e, g);
  }
  return e;
}

/**
 * True when every question group passed its internal check and every listening segment has verified audio.
 * Users never review generated content themselves; verification runs inside the production pipeline.
 */
export function readyToTake(e) {
  return (
    e.groups.length > 0 &&
    e.groups.every(
      (g) =>
        g.status === "ready" &&
        (!isAudioGroup(e, g) ||
          (g.segments.length > 0 && g.segments.every((s) => s.status === "ready" && s.duration > 0))),
    )
  );
}
export const visibleExams = () => Object.values(EXAMS).filter((x) => !x.hidden);
export const audioReady = readyToTake;

export function phaseDurations(e) {
  const exam = examOf(e);
  const counts = Object.fromEntries(sectionIds(e).map((id) => [id, 0]));
  for (const g of e.groups) counts[sectionOf(e, g)] += g.count;
  const out = {};
  for (const [id, section] of Object.entries(exam.sections)) {
    if (!counts[id]) out[id] = 0;
    else if (section.fullSeconds)
      out[id] = Math.ceil((section.fullSeconds * counts[id]) / section.fullCount) * 1000;
    else out[id] = (e.config?.minutes ?? Math.round(counts[id] * 1.5)) * 60000;
  }
  return out;
}

/** Pauses used both by the exam player and by the joined listening file (seconds). */
export const GAPS = { turn: 0.35, cue: 0.6, part12: 5, part34: 8, directions: 1.5 };

/** Test-book directions (English, as printed on the paper). Listening texts match the bundled direction clips. */
export const PAPER_DIRECTIONS = {
  1: "Directions: For each question in this part, you will see a photograph in your test book and hear four statements about it. Choose the one statement that best describes the photograph, and mark your answer on the answer sheet. The statements are not printed in your test book, and you will hear them only one time.",
  2: "Directions: In this part, you will hear a question or a statement, followed by three responses. Choose the best response and mark your answer on the answer sheet. The question and the responses are not printed in your test book, and you will hear them only one time.",
  3: "Directions: In this part, you will hear short conversations between two or more people. After each conversation, you will hear three questions about it. Choose the best answer to each question and mark it on the answer sheet. Some questions refer to a graphic in your test book. You will hear each conversation only one time.",
  4: "Directions: In this part, you will hear short talks given by one speaker. After each talk, you will hear three questions about it. Choose the best answer to each question and mark it on the answer sheet. Some questions refer to a graphic in your test book. You will hear each talk only one time.",
  5: "Directions: Each sentence below has a blank. Choose the word or phrase that best completes the sentence, and mark your answer on the answer sheet.",
  6: "Directions: Read each text below. Some words, phrases, or sentences are missing. Choose the answer that best completes each blank, and mark it on the answer sheet.",
  7: "Directions: In this part, you will read different kinds of texts, such as e-mails, notices, articles, and text messages. Answer the questions that follow each text or group of texts, and mark your answers on the answer sheet.",
};

/** Question numbers after which a full listening section says "turn to the next page" (real test book pages). */
export const NEXT_PAGE_AFTER = new Set([2, 6, 43, 64, 82]);

const ONES =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS_WORDS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
/** 1–100 as spoken English ("thirty-two"), so narration can be checked word by word. */
export function numberWords(n) {
  if (n === 100) return "one hundred";
  if (n < 20) return ONES[n];
  return TENS_WORDS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "");
}

/** Real TOEIC numbering: every part starts at its test-book number, also in episodes with only some parts. */
export const TOEIC_FIRST = { 1: 1, 2: 7, 3: 32, 4: 71, 5: 101, 6: 131, 7: 147 };

/** Number of the group's first question, as printed on the paper and spoken by the narrator. */
export function firstNumberOf(e, g) {
  if (e?.exam === "jlpt") {
    // Paper sections number questions continuously; each listening 問題 starts again at 1 (1番, 2番 …).
    const section = sectionOf(e, g);
    let n = 1;
    for (const x of e.groups ?? []) {
      if (x.id === g.id) return n;
      if (sectionOf(e, x) === section && (section !== "L" || x.part === g.part)) n += x.count;
    }
    return n;
  }
  const toeic = (e?.exam ?? "toeic") === "toeic";
  if (!e?.groups?.some((x) => x.id === g.id)) {
    // A group parsed on its own: standard TOEIC numbering by its position in the part.
    const i = Number(String(g.id).split("-")[1]) - 1;
    return { 1: 1 + i, 2: 7 + i, 3: 32 + 3 * i, 4: 71 + 3 * i }[g.part] ?? 1;
  }
  let n = toeic ? (TOEIC_FIRST[g.part] ?? 1) : 1;
  for (const x of e.groups) {
    if (x.id === g.id) return n;
    if (!toeic || x.part === g.part) n += x.count;
  }
  return n;
}

/** Question id → number shown on the paper, answer sheet and results. */
export function questionNumbers(e) {
  const out = new Map();
  for (const g of e.groups) {
    const first = firstNumberOf(e, g);
    (g.questions ?? []).forEach((q, i) => out.set(q.id, first + i));
  }
  return out;
}

/** Episodes with exactly the 100 TOEIC listening questions get directions and question-number cues. */
export const isFullListening = (e) => {
  if (e.exam !== "toeic") return false;
  const c = questionCounts(e);
  return c[1] === 6 && c[2] === 25 && c[3] === 39 && c[4] === 30;
};

/**
 * The listening section as played in the exam: optional direction/number clips (e.directions, full LC only),
 * every segment, and the answer time a real test leaves — 5 s after each Part 1/2 item, 8 s after each Part 3/4
 * question, a short breath between conversation turns.
 */
export function audioTimeline(e) {
  if (e.exam === "jlpt") return jlptTimeline(e);
  if (e.exam === "opic") {
    // Each question is played on its own in the speaking test; the timeline only lists them in order.
    let at = 0;
    return e.groups.flatMap((g) =>
      (g.segments ?? []).map((s) => {
        const item = { ...s, kind: "segment", groupId: g.id, start: at, end: at + (s.duration ?? 0) };
        at = item.end + 1;
        return item;
      }),
    );
  }
  const clips = e.directions?.clips ?? null;
  // Part directions play in every TOEIC listening episode; the section intro/end, number cues and page turns only
  // fit the full 100-question layout.
  const full = isFullListening(e);
  const fullOnly = (key) => /^(?:lc-intro|lc-end|next-page)$/.test(key);
  const list = [];
  let at = 0;
  const add = (entry, duration, gap) => {
    list.push({ ...entry, start: at, end: at + duration });
    at += duration + gap;
  };
  const cue = (key, gap, groupId = null) => {
    if (!full && fullOnly(key)) return;
    const c = clips?.[key];
    if (c)
      add(
        {
          id: `dir-${key}`,
          kind: "direction",
          key,
          groupId,
          audio: `/api/directions/${key}.wav`,
          text: c.text,
          speaker: "narrator",
          status: "ready",
          duration: c.duration,
        },
        c.duration,
        gap,
      );
  };
  cue("lc-intro", GAPS.directions);
  let number = 0,
    lastPart = 0;
  for (const g of e.groups) {
    if (!isAudioGroup(e, g)) {
      number += g.count;
      continue;
    }
    if (g.part !== lastPart) {
      cue(`p${g.part}-directions`, GAPS.directions);
      if (g.part === 1) cue("p1-begin", GAPS.directions);
      lastPart = g.part;
    }
    const segs = g.segments ?? [];
    if (segs.some((s) => s.role)) {
      // Real-test order. Part 1–2: fixed number cue, then the item (Part 2: question voice, then response voice).
      // Part 3–4: the narrator reads the set introduction and "Number N. <question>" as episode segments.
      segs.forEach((s, i) => {
        const n = firstNumberOf(e, g) + (s.q ?? 0);
        if (s.role === "prompt" || (g.part === 1 && s.role === "choices")) cue(`num-${n}`, GAPS.cue, g.id);
        const next = segs[i + 1];
        const gap =
          s.role === "intro" || s.role === "prompt"
            ? GAPS.cue
            : s.role === "turn"
              ? next?.role === "turn"
                ? GAPS.turn
                : GAPS.directions
              : g.part <= 2
                ? GAPS.part12
                : GAPS.part34;
        add({ ...s, kind: "segment", groupId: g.id }, s.duration ?? 0, gap);
        const answered = s.role === "question" || s.role === "choices";
        if (answered && NEXT_PAGE_AFTER.has(n)) cue("next-page", GAPS.directions, g.id);
      });
      number += g.count;
      continue;
    }
    const onePerQuestion = g.part <= 2 && segs.length === g.count;
    const firstQuestion = g.part >= 3 ? Math.max(0, segs.length - g.count) : 0;
    if (g.part >= 3) cue(`intro-${number + 1}-${number + g.count}`, GAPS.cue, g.id);
    segs.forEach((s, i) => {
      const isQuestion = onePerQuestion || (g.part >= 3 && i >= firstQuestion);
      if (isQuestion) cue(`num-${number + 1 + (g.part >= 3 ? i - firstQuestion : i)}`, GAPS.cue, g.id);
      const gap = !isQuestion ? GAPS.turn : g.part <= 2 ? GAPS.part12 : GAPS.part34;
      add({ ...s, kind: "segment", groupId: g.id }, s.duration ?? 0, gap);
    });
    // Episodes from 0.1.x read Part 1/2 choices as separate clips: leave the answer time after the item.
    if (g.part <= 2 && !onePerQuestion) at += g.count * GAPS.part12;
    number += g.count;
  }
  cue("lc-end", 0);
  return list;
}

export const questionsOf = (e) => e.groups.flatMap((g) => g.questions ?? []);

export function questionCounts(e) {
  const counts = {};
  for (const g of e.groups) counts[g.part] = (counts[g.part] ?? 0) + g.count;
  return counts;
}

/**
 * JLPT listening as played: every segment carries a role. 問題 directions, then per item "N番" with the situation
 * and question, the conversation, the question again and the answer time (ポイント理解 adds reading time after
 * the question; 概要理解/発話表現/即時応答 read the options aloud).
 */
function jlptTimeline(e) {
  const list = [];
  let at = 0;
  for (const g of e.groups) {
    if (!isAudioGroup(e, g)) continue;
    const kind = partsOf(e)[g.part]?.kind;
    const segs = g.segments ?? [];
    segs.forEach((s, i) => {
      const next = segs[i + 1];
      const nextSameItem = next && next.q === s.q;
      let gap;
      if (s.role === "directions") gap = JLPT_GAPS.directions;
      else if (s.role === "prompt")
        gap = kind === "point" && next?.role === "turn" ? JLPT_GAPS.read : JLPT_GAPS.cue;
      else if (s.role === "line") gap = JLPT_GAPS.cue;
      else if (s.role === "turn") gap = next?.role === "turn" ? JLPT_GAPS.turn : JLPT_GAPS.cue;
      else if (s.role === "question")
        gap = nextSameItem && next.role === "choices" ? JLPT_GAPS.cue : JLPT_GAPS.answer;
      else gap = kind === "summary" ? JLPT_GAPS.answer : JLPT_GAPS.short; // choices read aloud
      list.push({ ...s, kind: "segment", groupId: g.id, start: at, end: at + (s.duration ?? 0) });
      at += (s.duration ?? 0) + gap;
    });
  }
  return list;
}

export { jlptBlueprint };
