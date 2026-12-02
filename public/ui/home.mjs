import {
  h,
  icon,
  card,
  chip,
  progress,
  empty,
  fmtDate,
  fmtClock,
  button,
  toast,
  toastError,
  segmented,
} from "./dom.mjs";
import { api, loadLibrary, production } from "./api.mjs";
import {
  currentLevel,
  weakParts,
  weakPractice,
  diagnosticSet,
  daysUntil,
  ddayLabel,
  isDue,
  answeredToday,
  currentText,
  opicLevel,
} from "../lib/study.mjs";
import { OPIC_GRADES } from "../lib/opic.mjs";
import { JLPT_LEVELS } from "../lib/jlpt.mjs";
import { partShort } from "../lib/route.mjs";
import { scoreBars } from "./lux-bars.mjs";
import { studyHeatmap } from "./lux-heat.mjs";
import { visibleExams, examOf } from "../lib/exams.mjs";
import {
  progressOf,
  openAttempt,
  finishedAttempts,
  percentOf,
  examName,
  STAGE_LABEL,
  STAGE_KIND,
  partsSummary,
} from "./model.mjs";

const sectionPercent = (a, id) => {
  const s = a.summary?.bySection?.[id] ?? a.summary?.[id];
  return s?.total ? Math.round((s.correct / s.total) * 1000) / 10 : null;
};

export async function render(page, ctx) {
  const { go } = ctx;
  const [allEpisodes, allNotes, study, routes] = await Promise.all([
    loadLibrary(),
    api("notebook").catch(() => ({ entries: [] })),
    api("study").catch(() => ({ space: "all", goals: {} })),
    api("routes").catch(() => ({})),
  ]);
  // Exam space: the home shows one exam hall's own dashboard, or every exam side by side ("전체").
  const space =
    study.space !== "all" && visibleExams().some((x) => x.id === study.space) ? study.space : "all";
  const inSpace = (e) => space === "all" || e.exam === space;
  const episodes = allEpisodes.filter(inSpace);
  const examById = new Map(allEpisodes.map((e) => [e.id, e.exam]));
  const notebook = {
    entries: allNotes.entries.filter((n) => space === "all" || examById.get(n.episodeId) === space),
  };
  const allResults = allEpisodes
    .flatMap((e) => finishedAttempts(e).map((a) => ({ e, a, p: percentOf(a) })))
    .filter((r) => r.p !== null);
  const rerender = () => {
    page.replaceChildren();
    return render(page, ctx);
  };
  const setSpace = async (id) => {
    await api("study", { space: id });
    page.classList.remove(...[...page.classList].filter((c) => c.startsWith("space-")));
    await rerender();
  };
  page.classList.remove(...[...page.classList].filter((c) => c.startsWith("space-")));
  page.classList.add("space-" + space);
  const active = episodes.map((e) => [e, openAttempt(e)]).find(([, a]) => a);
  const results = episodes
    .flatMap((e) => finishedAttempts(e).map((a) => ({ e, a, p: percentOf(a) })))
    .filter((r) => r.p !== null)
    .sort((x, y) => x.a.submittedAt - y.a.submittedAt);
  const drafts = episodes.filter((e) => progressOf(e).stage !== "ready");
  const ready = episodes.filter((e) => progressOf(e).stage === "ready");
  const open = notebook.entries.filter((n) => isDue(n)).length;
  const hour = new Date().getHours();
  const greeting =
    hour < 6
      ? "늦은 밤에도 꾸준하네요"
      : hour < 12
        ? "좋은 아침이에요"
        : hour < 18
          ? "오늘도 한 회차 해볼까요"
          : "오늘 하루 마무리 연습";

  const hero = h(
    "section",
    { class: "hero" },
    h(
      "div",
      { class: "hero-text" },
      h("span", { class: "eyebrow", text: "MARK & LISTEN" }),
      h("h1", { text: active ? "진행 중인 시험이 있어요" : greeting }),
      h("p", {
        text: active
          ? `${active[0].title} · ${examOf(active[0]).sections[active[1].phase]?.label ?? active[1].phase} 영역 · ${active[1].waiting ? "시작 전" : `남은 시간 ${fmtClock(active[1].phaseEndsAt - Date.now())}`}`
          : "회차를 만들고, 실전처럼 풀고, 틀린 문제만 다시 봅니다. 완성된 회차는 인터넷 없이도 응시할 수 있어요.",
      }),
    ),
    h(
      "div",
      { class: "hero-actions" },
      active
        ? h(
            "a",
            { class: "btn btn-accent btn-lg", href: `#/exam/${active[0].id}/${active[1].id}` },
            icon("play"),
            h("span", { text: "이어서 풀기" }),
          )
        : ready[0]
          ? h(
              "a",
              { class: "btn btn-accent btn-lg", href: `#/episode/${ready[0].id}` },
              icon("play"),
              h("span", { text: "준비된 회차 풀기" }),
            )
          : h(
              "a",
              { class: "btn btn-accent btn-lg", href: "#/halls" },
              icon("plus"),
              h("span", { text: "첫 회차 만들기" }),
            ),
      h(
        "a",
        { class: "btn btn-on-dark", href: "#/halls" },
        icon("halls"),
        h("span", { text: "시험관 둘러보기" }),
      ),
    ),
  );

  const avg = results.length
    ? Math.round(results.slice(-5).reduce((n, r) => n + r.p, 0) / Math.min(5, results.length))
    : null;
  const stats = h(
    "div",
    { class: "stats" },
    stat("응시 가능", ready.length, "회차"),
    stat("제작 중", drafts.length, "회차"),
    stat("최근 5회 평균", avg === null ? "—" : avg, avg === null ? "" : "%"),
    stat("오늘 복습할 오답", open, "문항", "#/notebook"),
  );

  const shortDate = (ms) =>
    new Date(ms)
      .toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" })
      .replace(/\.\s?/g, "/")
      .replace(/\/$/, "");
  const setOf = (button, title, list) => {
    const last = list.slice(-12);
    return {
      button,
      title: `${title} 최근 ${last.length}회 평균`,
      prefix: "첫 회 대비",
      labels: last.map((r) => shortDate(r.a.submittedAt)),
      full: last.map((r) => `${r.e.title} · ${fmtDate(r.a.submittedAt)}`),
      values: last.map((r) => r.p),
      rows: last,
    };
  };
  const sets = (space === "all"
    ? null
    : [
        setOf(
          examName({ exam: space }).replace(/관$/, ""),
          examName({ exam: space }).replace(/관$/, ""),
          results,
        ),
      ]) ?? [
    setOf("전체", "전체", results),
    setOf(
      "토익",
      "TOEIC",
      results.filter((r) => r.e.exam === "toeic"),
    ),
    setOf(
      "JLPT",
      "JLPT",
      results.filter((r) => r.e.exam === "jlpt"),
    ),
    setOf(
      "필기",
      "객관식",
      results.filter((r) => r.e.exam === "cbt"),
    ),
  ];
  const chart = card(
    { class: "trend" },
    h(
      "div",
      { class: "card-head" },
      h("h2", { text: "최근 성적" }),
      h("small", { class: "muted", text: "정답률 · 막대를 두 번 누르면 복습 열기" }),
    ),
    results.length
      ? scoreBars(sets, {
          onOpen: (k, j) => {
            const r = sets[k].rows[j];
            if (r) go(`review/${r.e.id}/${r.a.id}`);
          },
        })
      : h("p", {
          class: "muted",
          text: "아직 채점된 응시가 없어요. 첫 회차를 끝내면 추이가 여기에 쌓입니다.",
        }),
  );

  const days = new Map();
  for (const r of results) {
    const d = new Date(r.a.submittedAt);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    days.set(k, (days.get(k) ?? 0) + Object.keys(r.a.marks ?? {}).length);
  }
  const activity = card(
    {},
    h(
      "div",
      { class: "card-head" },
      h("h2", { text: "학습 기록" }),
      h("small", {
        class: "muted",
        text: `최근 12주 · 푼 문항 ${[...days.values()].reduce((a, b) => a + b, 0)}개`,
      }),
    ),
    studyHeatmap(days),
  );

  const working = card(
    {},
    h(
      "div",
      { class: "card-head" },
      h("h2", { text: "제작 중인 회차" }),
      h("a", { class: "link", href: "#/library", text: "전체 보기" }),
    ),
    drafts.length
      ? h("div", { class: "list" }, ...drafts.slice(0, 4).map((e) => episodeRow(e)))
      : h("p", { class: "muted", text: "제작 중인 회차가 없어요." }),
  );

  const hallCards = h(
    "div",
    { class: "hall-mini" },
    ...visibleExams().map((x) =>
      h(
        "a",
        { class: "hall-chip hall-" + x.id, href: "#/create/" + x.id },
        h("strong", { text: x.hall }),
        h("small", { text: x.tagline }),
        icon("arrow", 16),
      ),
    ),
  );

  // Latest Codex study report, if any, as the dashboard's study advice.
  const advised = results.filter((r) => r.a.analysis).at(-1);
  const advice = advised
    ? card(
        { class: "advice" },
        h(
          "div",
          { class: "card-head" },
          h("h2", {}, icon("sparkle", 18), " 추천 학습"),
          h("a", { class: "link", href: `#/review/${advised.e.id}/${advised.a.id}`, text: "분석 리포트" }),
        ),
        h(
          "p",
          { class: "next-focus" },
          h("strong", { text: "지금 집중할 것: " }),
          advised.a.analysis.nextFocus,
        ),
        h(
          "ul",
          { class: "plan-list" },
          ...advised.a.analysis.plan
            .slice(0, 3)
            .map((p) =>
              h(
                "li",
                {},
                h("strong", { text: p.title }),
                p.minutes ? chip(`${p.minutes}분`) : null,
                h("p", { class: "muted small", text: p.detail }),
              ),
            ),
        ),
        h("small", {
          class: "muted",
          text: `${advised.e.title} · ${fmtDate(advised.a.submittedAt)} 응시 기준 · 약점: ${advised.a.analysis.weaknesses
            .slice(0, 3)
            .map((w) => w.area)
            .join(", ")}`,
        }),
      )
    : null;
  const spaceBar = h(
    "div",
    { class: "space-bar" },
    h("small", { class: "muted", text: "준비 중인 시험" }),
    segmented(
      [["all", "전체"], ...visibleExams().map((x) => [x.id, x.hall.replace(/관$/, "")])],
      space,
      (v) => void setSpace(v).catch(toastError),
      "시험 공간",
    ),
  );
  const top =
    space === "all"
      ? myExams(allResults, allEpisodes, allNotes.entries, study, setSpace)
      : [
          space === "toeic" || space === "jlpt"
            ? routeCard(space, routes[space], episodes, study, { go, rerender })
            : null,
          levelCard(space, allResults, study, notebook.entries, episodes, { go, rerender }),
        ];
  page.append(
    hero,
    spaceBar,
    ...[top].flat().filter(Boolean),
    stats,
    advice,
    h(
      "div",
      { class: "grid-2" },
      h("div", { class: "stack" }, chart, activity),
      h(
        "div",
        { class: "stack" },
        working,
        card(
          {},
          h("div", { class: "card-head" }, h("h2", { text: "새 회차 만들기" })),
          space === "all"
            ? hallCards
            : (hallCards.querySelector(".hall-" + space)?.cloneNode(true) ?? hallCards),
        ),
      ),
    ),
  );
  if (!episodes.length)
    page.append(
      empty(
        "아직 회차가 없어요",
        "TOEIC관에서 전체 200문항이나 파트별 회차를 만들면 음원까지 준비된 뒤 인터넷 없이 풀 수 있어요.",
        h("a", { class: "btn btn-primary", href: "#/halls", text: "시험관으로" }),
      ),
    );
}

function stat(label, value, unit, href) {
  const body = [
    h("small", { text: label }),
    h("strong", {}, String(value), unit ? h("span", { text: unit }) : null),
  ];
  return href ? h("a", { class: "stat", href }, ...body) : h("div", { class: "stat" }, ...body);
}

const localDay = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Today's set and the learning route Codex designed for this exam. */
function routeCard(space, route, episodes, study, { go, rerender }) {
  const today = localDay();
  const daily = episodes.find((e) => e.config?.daily === today);
  const minutes = study.goals?.[space]?.minutes ?? 15;
  const build = async () => {
    toast("Codex가 학습 루트를 설계하고 있어요. 30초~1분 정도 걸립니다.");
    await api("route", { exam: space });
    toast("학습 루트를 만들었어요.", "ok");
    await rerender();
  };
  if (!route) return startCard(space, episodes, study, { go, rerender, build });
  const stage = route.stages[route.current] ?? route.stages[0];
  const partName = (p) => partShort(space, route.level, p);
  const p = daily ? progressOf(daily) : null;
  const done = daily ? finishedAttempts(daily)[0] : null;
  const dailyState = !daily
    ? h(
        "div",
        { class: "daily-state" },
        h("span", { text: `오늘 세트 · 약 ${minutes}분` }),
        button(
          "오늘의 학습 만들기",
          async () => {
            const r = await api("daily", { exam: space });
            toast("오늘의 세트를 만들었어요. 문항 생성을 시작합니다.", "ok");
            production.start(r.episode.id).catch((err) => toastError(err));
            go("episode/" + r.episode.id);
          },
          { kind: "primary", iconName: "play" },
        ),
      )
    : done
      ? h(
          "div",
          { class: "daily-state" },
          chip("오늘 완료", "ok"),
          h("span", { text: `정답률 ${percentOf(done) ?? "—"}%` }),
          h("a", { class: "btn btn-sm", href: `#/review/${daily.id}/${done.id}`, text: "복습 보기" }),
        )
      : p.stage === "ready"
        ? h(
            "div",
            { class: "daily-state" },
            h("span", { text: `${daily.title} · ${p.questions}문항` }),
            h(
              "a",
              { class: "btn btn-primary", href: "#/episode/" + daily.id },
              icon("play", 16),
              h("span", { text: "오늘의 학습 시작" }),
            ),
          )
        : h(
            "div",
            { class: "daily-state" },
            h("span", { text: `오늘 세트 준비 중 · ${p.percent}%` }),
            progress(p.percent, 100),
            h("a", { class: "btn btn-sm", href: "#/episode/" + daily.id, text: "제작 화면" }),
          );
  return card(
    { class: "route-card space-" + space },
    h(
      "div",
      { class: "card-head" },
      h("h2", {}, icon("sparkle", 18), ` 오늘의 학습 · ${stage.title}`),
      button("루트 다시 짜기", build, { small: true, iconName: "refresh" }),
    ),
    dailyState,
    h(
      "div",
      { class: "focus-list" },
      h("strong", { text: "이번 단계 집중" }),
      ...stage.focus.map((f) =>
        h(
          "span",
          { class: "focus-item", title: f.why },
          h("b", { text: partName(f.part) }),
          f.skill ? ` · ${f.skill}` : "",
        ),
      ),
      chip({ easy: "쉬운 난이도", medium: "실전 난이도", hard: "어려운 난이도" }[stage.difficulty]),
    ),
    h(
      "ol",
      { class: "route-steps" },
      ...route.stages.map((s, i) =>
        h(
          "li",
          { class: [i < route.current && "past", i === route.current && "now"] },
          h("strong", { text: s.title }),
          h("small", {
            class: "muted",
            text: `${s.days}일 · ${s.focus.map((f) => partName(f.part) + (f.skill ? " " + f.skill : "")).join(", ")} · ${s.exitPercent}% 달성 시 다음`,
          }),
        ),
      ),
    ),
    route.summary ? h("p", { class: "muted small", text: route.summary }) : null,
    h(
      "label",
      { class: "check-line" },
      h("input", {
        type: "checkbox",
        checked: study.autoDaily !== false,
        onchange: (ev) => void api("study", { autoDaily: ev.target.checked }).catch(toastError),
      }),
      h("span", { text: "앱이 켜져 있으면(트레이 포함) 오늘 세트를 미리 만들어 두기" }),
    ),
  );
}

/**
 * Before a route: check the level first — take the short diagnostic or enter a current score — then let
 * Codex design the route from it.
 */
function startCard(space, episodes, study, { go, rerender, build }) {
  const goal = study.goals?.[space] ?? {};
  const level = goal.level ?? goal.current?.level ?? "N3";
  const measured = episodes.some(
    (e) => finishedAttempts(e).length && (space !== "jlpt" || e.config?.level === level),
  );
  const diag = episodes.find((e) => /진단 테스트/.test(e.title) && !finishedAttempts(e).length);
  const known = measured || !!goal.current;

  const form = h("div", { class: "goal-editor", hidden: true });
  const num = (placeholder, max) =>
    h("input", { class: "input", type: "number", min: "0", max: String(max), step: "5", placeholder });
  if (space === "toeic") {
    const lc = num("예: 380", 495),
      rc = num("예: 340", 495),
      total = num("예: 720", 990);
    form.append(
      h("label", { class: "field" }, h("span", { text: "LC" }), lc),
      h("label", { class: "field" }, h("span", { text: "RC" }), rc),
      h("label", { class: "field" }, h("span", { text: "또는 총점만" }), total),
      button(
        "저장",
        async () => {
          await saveCurrent({ lc: lc.value, rc: rc.value, total: total.value });
        },
        { kind: "primary", small: true },
      ),
    );
  } else {
    const lv = h(
      "select",
      { class: "input" },
      ...JLPT_LEVELS.map((l) => h("option", { value: l, text: l, selected: l === level })),
    );
    const total = h("input", { class: "input", type: "number", min: "0", max: "180", placeholder: "예: 98" });
    form.append(
      h("label", { class: "field" }, h("span", { text: "레벨" }), lv),
      h("label", { class: "field" }, h("span", { text: "총점 (180점 만점)" }), total),
      button("저장", () => saveCurrent({ level: lv.value, total: total.value }), {
        kind: "primary",
        small: true,
      }),
    );
  }
  async function saveCurrent(current) {
    const next = { ...study.goals, [space]: { ...goal, current: { ...current, at: Date.now() } } };
    const saved = await api("study", { goals: next });
    if (!saved.goals?.[space]?.current)
      throw Error("점수를 확인하세요. TOEIC은 LC·RC 5~495 또는 총점 10~990입니다.");
    toast("현재 점수를 저장했어요. 이제 학습 루트를 만들 수 있어요.", "ok");
    await rerender();
  }

  const step = (n, title, done, ...body) =>
    h(
      "div",
      { class: ["start-step", done && "done"] },
      h("span", { class: "step-no", text: done ? "✓" : String(n) }),
      h("div", { class: "stack" }, h("strong", { text: title }), ...body),
    );
  return card(
    { class: "route-card space-" + space },
    h("div", { class: "card-head" }, h("h2", {}, icon("sparkle", 18), " 학습 시작하기")),
    step(
      1,
      "지금 실력 확인",
      known,
      h("p", {
        class: "muted small",
        text: known
          ? measured
            ? "응시 기록으로 유형별 실력을 확인했어요."
            : `입력한 점수: ${currentText(space, goal.current)} · 진단 테스트를 보면 유형별로 더 정확해져요.`
          : "유형별로 2~3문항씩 담은 진단 테스트(약 20분)를 보거나, 최근 시험 점수를 입력하세요.",
      }),
      h(
        "div",
        { class: "row wrap" },
        diag
          ? h(
              "a",
              { class: "btn btn-primary btn-sm", href: "#/episode/" + diag.id },
              icon("play", 15),
              h("span", {
                text: progressOf(diag).stage === "ready" ? "진단 테스트 보기" : "진단 테스트 준비 중",
              }),
            )
          : button(
              "진단 테스트 만들기",
              async () => {
                const e = await api("episodes", diagnosticSet(space, level));
                toast("진단 테스트를 만들었어요. 준비되면 바로 응시하세요.", "ok");
                production.start(e.id).catch((err) => toastError(err));
                go("episode/" + e.id);
              },
              { kind: known ? "" : "primary", small: true, iconName: "sparkle" },
            ),
        button(goal.current ? "점수 다시 입력" : "현재 점수 입력", () => (form.hidden = !form.hidden), {
          small: true,
          iconName: "edit",
        }),
      ),
      form,
    ),
    step(
      2,
      "학습 루트 만들기",
      false,
      h("p", {
        class: "muted small",
        text: "목표·시험일과 확인한 실력으로 Codex(가벼운 모델)가 시험일까지의 단계를 설계하고, 그 루트대로 매일 짧은 세트를 만들어 드려요.",
      }),
      h(
        "div",
        { class: "row" },
        button("학습 루트 만들기", build, {
          kind: "primary",
          small: true,
          iconName: "sparkle",
          disabled: !known,
        }),
      ),
    ),
  );
}

/** "전체" space: one card per exam hall with its D-day, current level and today's reviews. */
function myExams(results, episodes, notes, study, setSpace) {
  const examOfNote = new Map(episodes.map((e) => [e.id, e.exam]));
  return h(
    "div",
    { class: "my-exams" },
    ...visibleExams().map((x) => {
      const goal = study.goals?.[x.id];
      const lv = x.id === "opic" ? opicLevel(episodes) : currentLevel(results, x.id, goal);
      const due = notes.filter((n) => examOfNote.get(n.episodeId) === x.id && isDue(n)).length;
      const d = daysUntil(goal?.date);
      return h(
        "button",
        {
          type: "button",
          class: "card my-exam space-" + x.id,
          onclick: () => void setSpace(x.id).catch(toastError),
        },
        h(
          "div",
          { class: "card-head" },
          h("h2", { text: x.hall }),
          d != null ? chip(ddayLabel(d), d <= 14 ? "warn" : "info") : null,
        ),
        h("p", { class: "my-exam-score" }, ...levelHeadline(lv, goal)),
        h("small", { class: "muted" }, `${goalText(x.id, goal) || "목표 미설정"} · 오늘 복습 ${due}문항`),
        h("span", { class: "link" }, "이 시험 공간으로 ", icon("arrow", 14)),
      );
    }),
  );
}

const goalText = (id, g) =>
  !g
    ? ""
    : id === "toeic"
      ? g.target
        ? `목표 ${g.target}점`
        : ""
      : id === "jlpt"
        ? g.level
          ? `목표 ${g.level} 합격`
          : ""
        : id === "opic"
          ? g.target
            ? `목표 ${g.target}`
            : ""
          : g.target
            ? `목표 평균 ${g.target}점`
            : "";

function levelHeadline(lv, goal) {
  if (lv?.exam === "opic")
    return [
      h("strong", { text: lv.grade }),
      h("span", {
        text: ` 추정 등급 · 평가 ${lv.attempts}회${lv.history.length > 1 ? ` (이전 ${lv.history[1]})` : ""}`,
      }),
    ];
  if ((!lv || !lv.answered) && goal?.current)
    return [
      h("strong", { text: String(goal.current.total) }),
      h("span", {
        text: ` 입력한 점수${goal.current.level ? " · " + goal.current.level + " (180점 만점)" : ""}`,
      }),
    ];
  if (!lv || (!lv.answered && lv.exam !== "jlpt"))
    return [h("span", { class: "muted", text: "아직 응시 기록이 없어요" })];
  if (lv.exam === "toeic") {
    if (lv.total)
      return [h("strong", { text: `${lv.total.low}–${lv.total.high}` }), h("span", { text: "점 추정" })];
    const [id, sec] = Object.entries(lv.sections)[0];
    return [h("strong", { text: `${sec.low}–${sec.high}` }), h("span", { text: ` ${id} 추정 (495점 만점)` })];
  }
  if (lv.exam === "jlpt") {
    if (!lv.answered) return [h("span", { class: "muted", text: `${lv.level} 응시 기록이 없어요` })];
    const est = lv.estimate;
    return [
      h("strong", { text: `${est.total}` }),
      h("span", { text: `/180 추정 · ${lv.level}` }),
      est.passed === null ? null : chip(est.passed ? "합격권" : "불합격권", est.passed ? "ok" : "danger"),
    ];
  }
  return [h("strong", { text: `${lv.percent}%` }), h("span", { text: " 정답률" })];
}

/** One exam space: goal and D-day, current level by section, weakest types, today's tasks. */
function levelCard(space, results, study, notes, episodes, { go, rerender }) {
  const goal = study.goals?.[space] ?? {};
  const lv = space === "opic" ? opicLevel(episodes) : currentLevel(results, space, goal);
  const d = daysUntil(goal.date);
  const due = notes.filter((n) => isDue(n)).length;
  const today = answeredToday(
    results.filter((r) => r.e.exam === space),
    notes,
  );
  const dailyGoal = 20;
  const level = goal.level ?? lv?.level ?? "N3";

  const make = async (body, label) => {
    const e = await api("episodes", body);
    toast(`${label}를 만들었어요. 문항 생성을 시작합니다.`, "ok");
    go("episode/" + e.id);
    production.start(e.id).catch((err) => toastError(err));
  };

  // Goal editor (inline).
  const editor = h("div", { class: "goal-editor", hidden: true });
  const dateInput = h("input", { class: "input", type: "date", value: goal.date ?? "" });
  const minutesInput = h(
    "select",
    { class: "input" },
    ...[10, 15, 20, 30].map((m) =>
      h("option", { value: m, text: `${m}분`, selected: m === (goal.minutes ?? 15) }),
    ),
  );
  const targetInput =
    space === "opic"
      ? h(
          "select",
          { class: "input" },
          ...OPIC_GRADES.map((g) =>
            h("option", { value: g, text: g, selected: g === (goal.target ?? "IH") }),
          ),
        )
      : space === "jlpt"
        ? h(
            "select",
            { class: "input" },
            ...JLPT_LEVELS.map((l) => h("option", { value: l, text: `${l} 합격`, selected: l === level })),
          )
        : h("input", {
            class: "input",
            type: "number",
            min: space === "toeic" ? "10" : "1",
            max: space === "toeic" ? "990" : "100",
            step: space === "toeic" ? "5" : "1",
            value: String(goal.target ?? ""),
            placeholder: space === "toeic" ? "예: 850" : "예: 60",
          });
  editor.append(
    h("label", { class: "field" }, h("span", { text: "시험일" }), dateInput),
    h("label", { class: "field" }, h("span", { text: "하루 학습" }), minutesInput),
    h(
      "label",
      { class: "field" },
      h("span", {
        text:
          space === "toeic"
            ? "목표 점수"
            : space === "jlpt"
              ? "목표 레벨"
              : space === "opic"
                ? "목표 등급"
                : "목표 평균",
      }),
      targetInput,
    ),
    button(
      "저장",
      async () => {
        const next = {
          ...study.goals,
          [space]: { date: dateInput.value || null, minutes: Number(minutesInput.value) },
        };
        if (space === "jlpt") next[space].level = targetInput.value;
        else if (space === "opic") next[space].target = targetInput.value;
        else next[space].target = Number(targetInput.value) || null;
        await api("study", { goals: next });
        toast("목표를 저장했어요.", "ok");
        await rerender();
      },
      { kind: "primary", small: true },
    ),
  );

  const sections = [];
  if (lv?.exam === "toeic")
    for (const [id, sec] of Object.entries(lv.sections ?? {}))
      sections.push(stat(`${id} 추정`, `${sec.low}–${sec.high}`, ""));
  if (lv?.exam === "jlpt" && lv.answered)
    for (const b of Object.values(lv.estimate.sections))
      sections.push(
        stat(
          `${b.label} · 기준 ${b.min}`,
          b.score === null ? "—" : b.score,
          b.score === null ? "" : `/${b.max}`,
        ),
      );
  const weak = weakParts(lv, space === "jlpt" ? 3 : 2);
  const practice = weakPractice(lv);
  const diag = diagnosticSet(space, level);

  // Today's tasks: reviews due, the daily question goal, a ready episode, the weak-type set.
  const ready = episodes.find((e) => progressOf(e).stage === "ready" && !finishedAttempts(e).length);
  const tasks = [
    due
      ? h(
          "a",
          { class: "task", href: "#/notebook" },
          icon("notebook", 16),
          h("span", { text: `오답 복습 ${due}문항` }),
          chip("오늘"),
        )
      : h("div", { class: "task done" }, icon("check", 16), h("span", { text: "오늘 복습할 오답 없음" })),
    h(
      "div",
      { class: ["task", today >= dailyGoal && "done"] },
      icon(today >= dailyGoal ? "check" : "edit", 16),
      h("span", { text: `오늘 ${today} / ${dailyGoal}문항` }),
      progress(Math.min(today, dailyGoal), dailyGoal, today >= dailyGoal ? "ok" : ""),
    ),
    ready
      ? h(
          "a",
          { class: "task", href: "#/episode/" + ready.id },
          icon("play", 16),
          h("span", { text: `${ready.title} 응시하기` }),
        )
      : null,
  ];

  return card(
    { class: "level-card space-" + space },
    h(
      "div",
      { class: "card-head" },
      h(
        "h2",
        {},
        space === "jlpt"
          ? `JLPT ${level} 현재 실력`
          : `${examName({ exam: space }).replace(/관$/, "")} 현재 실력`,
      ),
      h(
        "div",
        { class: "row" },
        d != null ? chip(`${ddayLabel(d)} · ${goal.date}`, d <= 14 ? "warn" : "info") : null,
        goalText(space, goal) ? chip(goalText(space, goal), "ok") : null,
        button(
          goal.date || goal.target || goal.level ? "목표 수정" : "목표·시험일 설정",
          () => (editor.hidden = !editor.hidden),
          {
            small: true,
            iconName: "flag",
          },
        ),
      ),
    ),
    editor,
    h("p", { class: "level-headline" }, ...levelHeadline(lv, goal)),
    sections.length ? h("div", { class: "stats compact" }, ...sections) : null,
    h("p", {
      class: "muted small",
      text:
        space === "opic"
          ? "가장 최근 모의 인터뷰를 전사와 AI 평가로 추정한 등급입니다. 발음·억양은 반영이 제한돼요."
          : lv?.answered
            ? `최근 ${lv.attempts}회 · ${lv.answered}문항 기준 추정치입니다. 공식 점수 환산과 다를 수 있어요.`
            : "진단 테스트를 보면 유형별로 2~3문항씩 풀어서 바로 현재 실력을 추정합니다.",
    }),
    weak.length
      ? h(
          "div",
          { class: "weak-list" },
          h("strong", { text: "약한 유형" }),
          ...weak.map((p) =>
            chip(
              `${partShort(space, lv.level, p.part)}${space === "jlpt" ? " " + p.ko : ""} ${p.percent}%`,
              p.percent < 50 ? "danger" : "warn",
            ),
          ),
        )
      : null,
    h("div", { class: "tasks" }, h("strong", { text: "오늘 할 일" }), ...tasks),
    h(
      "div",
      { class: "row wrap" },
      practice
        ? button("약점 연습 만들기", () => make(practice, "약점 연습"), { kind: "primary", iconName: "wand" })
        : null,
      diag && lv?.answered
        ? button("진단 테스트 다시 보기", () => make(diag, "진단 테스트"), { iconName: "sparkle" })
        : null,
    ),
  );
}

export function episodeRow(e) {
  const p = progressOf(e);
  const done = finishedAttempts(e)[0];
  return h(
    "a",
    { class: "row-item", href: "#/episode/" + e.id },
    h(
      "div",
      { class: "row-main" },
      h(
        "div",
        { class: "row-title" },
        h("strong", { text: e.title }),
        chip(STAGE_LABEL[p.stage], STAGE_KIND[p.stage]),
      ),
      h("small", { class: "muted", text: `${examName(e)} · ${partsSummary(e)} · ${p.questions}문항` }),
      p.stage === "ready" ? null : progress(p.percent, 100),
    ),
    h(
      "div",
      { class: "row-side" },
      done
        ? h("strong", { class: "score", text: `${percentOf(done) ?? "—"}%` })
        : h("small", { class: "muted", text: p.stage === "ready" ? "미응시" : p.percent + "%" }),
      icon("arrow", 16),
    ),
  );
}
