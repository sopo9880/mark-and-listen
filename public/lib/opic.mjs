// OPIc exam hall: background survey, self-assessment (1–6), the 12/15-question structure and grades.
// Survey items and level descriptions are our own wording; the structure follows what is publicly known
// about the test (intro, three 3-question combos, role-play, advanced questions at higher levels).

export const OPIC_GRADES = ["NL", "NM", "NH", "IL", "IM1", "IM2", "IM3", "IH", "AL"];
export const OPIC_SECONDS = 40 * 60;

/** Background survey. single: pick one; multi: free choice, at least 12 items across all multi groups. */
export const OPIC_SURVEY = [
  {
    id: "work",
    ko: "현재 하시는 일",
    single: true,
    items: [
      ["work-office", "회사에 다님", "works at a company"],
      ["work-home", "재택근무·재택 사업", "works from home"],
      ["work-teacher", "교사·강사", "teacher"],
      ["work-none", "일 경험 없음", "no work experience"],
    ],
  },
  {
    id: "student",
    ko: "학생 여부",
    single: true,
    items: [
      ["student-degree", "학위 과정 학생", "university student"],
      ["student-language", "어학 수업 수강 중", "taking language classes"],
      ["student-no", "학생 아님 (수업 들은 지 오래됨)", "not a student"],
    ],
  },
  {
    id: "home",
    ko: "사는 곳",
    single: true,
    items: [
      ["home-alone", "혼자 사는 집·아파트", "lives alone in a house or apartment"],
      ["home-friends", "친구·룸메이트와 함께", "lives with friends or roommates"],
      ["home-family", "가족과 함께", "lives with family"],
      ["home-dorm", "기숙사", "lives in a dormitory"],
    ],
  },
  {
    id: "leisure",
    ko: "여가 활동",
    items: [
      ["movies", "영화 보기", "going to the movies"],
      ["shows", "공연 보기", "watching performances and plays"],
      ["concerts", "콘서트 가기", "going to concerts"],
      ["park", "공원 가기", "going to parks"],
      ["camping", "캠핑", "camping"],
      ["beach", "해변 가기", "going to the beach"],
      ["cafe", "카페 가기", "going to cafes"],
      ["shopping", "쇼핑", "shopping"],
      ["tv", "TV·예능 보기", "watching TV and reality shows"],
      ["games", "게임하기", "playing games"],
      ["museum", "박물관·전시회 가기", "visiting museums and exhibitions"],
      ["sns", "SNS 하기", "using social media"],
    ],
  },
  {
    id: "hobby",
    ko: "취미·관심사",
    items: [
      ["music", "음악 감상", "listening to music"],
      ["instrument", "악기 연주", "playing an instrument"],
      ["cooking", "요리하기", "cooking"],
      ["reading", "독서", "reading"],
      ["drawing", "그림 그리기", "drawing"],
      ["photo", "사진 찍기", "taking photos"],
      ["pets", "반려동물 키우기", "raising pets"],
      ["singing", "노래 부르기", "singing"],
      ["writing", "글쓰기", "writing"],
    ],
  },
  {
    id: "sport",
    ko: "운동",
    items: [
      ["walking", "걷기", "walking"],
      ["jogging", "조깅", "jogging"],
      ["cycling", "자전거", "cycling"],
      ["swimming", "수영", "swimming"],
      ["gym", "헬스", "working out at a gym"],
      ["yoga", "요가", "yoga"],
      ["basketball", "농구", "basketball"],
      ["soccer", "축구", "soccer"],
      ["tennis", "테니스", "tennis"],
      ["no-sport", "운동 안 함", "does not exercise"],
    ],
  },
  {
    id: "travel",
    ko: "휴가·여행",
    items: [
      ["stay-home", "집에서 보내는 휴가", "vacations at home"],
      ["domestic", "국내 여행", "domestic travel"],
      ["abroad", "해외 여행", "overseas travel"],
      ["trip-domestic", "국내 출장", "domestic business trips"],
      ["trip-abroad", "해외 출장", "overseas business trips"],
    ],
  },
];

/** "Unexpected" topics that do not come from the survey (돌발). */
export const OPIC_UNEXPECTED = [
  ["bank", "banks"],
  ["hotel", "hotels"],
  ["recycling", "recycling"],
  ["geography", "geography of your country"],
  ["holidays", "holidays and festivals"],
  ["furniture", "furniture and appliances at home"],
  ["internet", "the internet"],
  ["phone", "mobile phones"],
  ["transport", "public transportation"],
  ["weather", "weather and seasons"],
  ["health", "staying healthy"],
  ["appointments", "appointments and plans"],
  ["restaurants", "eating out"],
  ["fashion", "fashion and clothes"],
  ["technology", "technology"],
  ["neighbors", "neighbors and neighborhoods"],
];

export const OPIC_LEVELS = [
  [1, "단어 몇 개나 외운 문장으로만 말할 수 있어요."],
  [2, "짧은 문장으로 나와 주변의 기본적인 이야기를 할 수 있어요."],
  [3, "익숙한 주제는 간단한 문장으로 이어서 말할 수 있어요."],
  [4, "익숙한 주제는 자신 있게 말하고, 일상적인 문제도 대화로 풀 수 있어요."],
  [5, "여러 주제를 자세히 설명하고, 경험을 시간 순서대로 길게 이야기할 수 있어요."],
  [6, "사회적인 문제까지 의견과 근거를 들어 조리 있게 이야기할 수 있어요."],
];

const ITEMS = new Map(
  OPIC_SURVEY.flatMap((g) => g.items.map(([id, ko, en]) => [id, { id, ko, en, group: g.id }])),
);
export const surveyItem = (id) => ITEMS.get(id);
export const unexpectedTopic = (id) => OPIC_UNEXPECTED.find(([k]) => k === id);

/** Checks a survey: one answer in every single-choice group and at least 12 picks in the others. */
export function cleanSurvey(ids) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => ITEMS.has(id)))];
  for (const g of OPIC_SURVEY.filter((g) => g.single))
    if (list.filter((id) => ITEMS.get(id).group === g.id).length !== 1)
      throw Error(`서베이: '${g.ko}'에서 하나를 고르세요.`);
  const multi = list.filter((id) => !OPIC_SURVEY.find((g) => g.id === ITEMS.get(id).group).single);
  if (multi.length < 12)
    throw Error(`서베이: 여가·취미·운동·여행에서 12개 이상 고르세요. (지금 ${multi.length}개)`);
  return list;
}

const TYPE_KO = {
  intro: "자기소개",
  describe: "묘사",
  routine: "습관·루틴",
  experience: "과거 경험",
  compare: "비교·변화",
  "roleplay-ask": "롤플레이 · 질문하기",
  "roleplay-solve": "롤플레이 · 문제 해결",
  "roleplay-experience": "롤플레이 · 관련 경험",
  issue: "사회 이슈·의견",
};
export const typeLabel = (t) => TYPE_KO[t] ?? t;

/**
 * The question plan for one test: each entry has its number, set, type and topic. Topics: two survey combos,
 * one unexpected combo, a role-play topic, and (levels 3–6) two closing questions.
 */
export function opicPlan(survey, level, random = Math.random) {
  const shuffle = (arr) => [...arr].sort(() => random() - 0.5);
  const multi = shuffle(survey.filter((id) => !OPIC_SURVEY.find((g) => g.id === ITEMS.get(id).group).single));
  const unexpected = shuffle(OPIC_UNEXPECTED.map(([k]) => k));
  const topic = (id) => ({ kind: ITEMS.has(id) ? "survey" : "unexpected", id });
  const [s1, s2, s3] = multi;
  const [u1, u2, u3] = unexpected;
  const combo = (set, t, types) => types.map((type) => ({ set, type, topic: topic(t) }));
  const plan = [{ set: 0, type: "intro", topic: null }];
  if (level <= 2) {
    plan.push(
      ...combo(1, s1, ["describe", "routine", "experience"]),
      ...combo(2, s2, ["describe", "routine", "experience"]),
      ...combo(3, u1, ["describe", "routine", "experience"]),
      ...combo(4, s3 ?? u2, ["roleplay-ask", "roleplay-experience"]),
    );
  } else {
    plan.push(
      ...combo(1, s1, ["describe", "routine", "experience"]),
      ...combo(2, random() < 0.5 ? s2 : u2, ["describe", "experience", "experience"]),
      ...combo(3, u1, ["describe", "compare", "experience"]),
      ...combo(4, s3 ?? u3, ["roleplay-ask", "roleplay-solve", "roleplay-experience"]),
      ...combo(5, level >= 5 ? u3 : (multi[3] ?? u3), ["compare", "issue"]),
    );
  }
  return plan.map((p, i) => ({ no: i + 1, ...p }));
}

export function topicName(t) {
  if (!t) return "";
  return t.kind === "survey" ? surveyItem(t.id)?.en : unexpectedTopic(t.id)?.[1];
}
export function topicKo(t) {
  if (!t) return "";
  if (t.kind === "survey") return surveyItem(t.id)?.ko ?? t.id;
  const ko = {
    bank: "은행",
    hotel: "호텔",
    recycling: "재활용",
    geography: "지형·지리",
    holidays: "명절·휴일",
    furniture: "가구·가전",
    internet: "인터넷",
    phone: "휴대폰",
    transport: "대중교통",
    weather: "날씨·계절",
    health: "건강",
    appointments: "약속",
    restaurants: "외식",
    fashion: "패션",
    technology: "기술",
    neighbors: "이웃·동네",
  };
  return `돌발 · ${ko[t.id] ?? t.id}`;
}

/** Highest grade a level's form can reach (lower forms cannot show advanced speech). */
export const gradeCap = (level) => (level <= 2 ? "IM2" : "AL");
export const cleanGrade = (g, level) => {
  const i = OPIC_GRADES.indexOf(g);
  if (i < 0) return null;
  return OPIC_GRADES[Math.min(i, OPIC_GRADES.indexOf(gradeCap(level)))];
};
