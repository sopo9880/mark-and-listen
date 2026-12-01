// Skill tags: the sub-skill each generated question practises, per TOEIC part and per JLPT question type.
// Codex picks one label from these lists when it writes a question; learning routes and daily sets aim at them.

export const TOEIC_SKILLS = {
  1: ["사람 동작", "사물 위치·상태", "풍경·배경"],
  2: ["의문사 의문문", "일반·부가 의문문", "제안·요청", "평서문 반응", "선택 의문문", "간접 응답"],
  3: ["주제·목적", "세부 정보", "다음 행동", "화자 의도", "시각 자료 연계", "장소·직업 추론"],
  4: ["주제·목적", "세부 정보", "다음 행동", "화자 의도", "시각 자료 연계", "청자·장소 추론"],
  5: ["품사 자리", "동사 시제·태", "수 일치", "대명사", "전치사", "접속사·관계사", "어휘"],
  6: ["문법", "어휘", "접속부사·연결어", "문장 삽입"],
  7: [
    "주제·목적",
    "세부 정보",
    "사실 확인(NOT/TRUE)",
    "추론",
    "의도 파악",
    "문장 삽입",
    "동의어",
    "복수 지문 연계",
  ],
};

export const JLPT_SKILLS = {
  "kanji-reading": ["음독", "훈독", "특수·장음·촉음"],
  orthography: ["동음 한자", "모양 비슷한 한자", "오쿠리가나"],
  "word-formation": ["접두어", "접미어", "복합어"],
  context: ["명사", "동사", "형용사·부사", "가타카나어"],
  paraphrase: ["유의어", "관용 표현", "부사"],
  usage: ["명사 용법", "동사 용법", "형용사·부사 용법"],
  "grammar-form": ["조사", "활용·접속", "문형 표현", "경어", "수수 표현"],
  "sentence-order": ["문형 배열", "수식 관계"],
  "text-grammar": ["접속사", "문말 표현", "지시어", "문맥 어휘"],
  "short-reading": ["주지 파악", "세부 정보", "필자 의도"],
  "mid-reading": ["이유·원인", "지시어", "세부 정보", "필자 의견"],
  "long-reading": ["주지 파악", "세부 정보", "필자 의견"],
  "integrated-reading": ["공통점", "차이점", "의견 비교"],
  "thematic-reading": ["주장 파악", "논거", "필자 의견"],
  "info-retrieval": ["조건 대조", "금액·시간 계산"],
  task: ["다음 행동", "순서", "조건 파악"],
  point: ["이유", "세부 정보", "심정"],
  summary: ["주제", "화자 의견"],
  utterance: ["부탁·허가", "인사·사과", "권유·제안"],
  quick: ["질문 응답", "의뢰 응답", "감정 반응"],
  "integrated-listening": ["선택 비교", "조건 대조"],
};

/** Skills a question of this part can carry. `parts` is partsOf(episode) (JLPT parts know their kind). */
export function skillsFor(examId, part, parts = null) {
  if (examId === "toeic") return TOEIC_SKILLS[part] ?? [];
  if (examId === "jlpt") return JLPT_SKILLS[parts?.[part]?.kind] ?? [];
  return [];
}

/** The skill label Codex returned, if it is one of the allowed ones. */
export const cleanSkill = (value, allowed) =>
  typeof value === "string" && allowed.includes(value.trim()) ? value.trim() : null;

/** Prompt rule asking for a skill tag on every question. */
export const skillRule = (allowed) =>
  allowed.length
    ? `Give every question "skill": exactly one of ${JSON.stringify(allowed)} — the sub-skill it tests.`
    : "";

/** Prompt rule for a learner's focus on one part (from the learning route): skill, difficulty and traps. */
export function focusRule(focus) {
  if (!focus) return "";
  const out = [];
  if (focus.skill)
    out.push(
      `This learner is practising "${focus.skill}": make at least half of the questions test that skill.`,
    );
  if (focus.difficulty)
    out.push(
      `Difficulty: ${{ easy: "easier than the real test", medium: "like the real test", hard: "harder than the real test" }[focus.difficulty] ?? "like the real test"}.`,
    );
  if (focus.traps?.length)
    out.push(
      `Where natural, include distractors of the kinds this learner often falls for: ${focus.traps.join(", ")}.`,
    );
  return out.join(" ");
}
