import { groupMaterial, richText, questionFigure } from "./material.mjs";
import { h, icon, card, chip, button, segmented, empty, fmtDate } from "./dom.mjs";
import { api, loadLibrary } from "./api.mjs";
import { partLabel, isAudioGroup } from "../lib/exams.mjs";
import { choiceMark, examName } from "./model.mjs";
import { isDue, REVIEW_DAYS } from "../lib/study.mjs";

const dayText = (ms) => {
  const days = Math.ceil((ms - Date.now()) / 86400000);
  return days <= 0 ? "오늘" : days === 1 ? "내일" : `${days}일 뒤`;
};

export async function render(page) {
  const [episodes, { entries }, study] = await Promise.all([
    loadLibrary(),
    api("notebook"),
    api("study").catch(() => ({ space: "all" })),
  ]);
  const byId = new Map(episodes.map((e) => [e.id, e]));
  const items = entries
    .map((n) => {
      const e = byId.get(n.episodeId);
      const g = e?.groups.find((g) => g.questions?.some((q) => q.id === n.questionId));
      const q = g?.questions.find((q) => q.id === n.questionId);
      return q ? { ...n, e, g, q } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.at - a.at);
  // Spaced review: notes come back after 1, 3, 7 and 14 days; the exam space set on the home applies here too.
  let scope = "today",
    exam = study.space ?? "all";
  const list = h("div", { class: "stack" });
  const counter = h("p", { class: "muted" });

  const draw = () => {
    const shown = items.filter(
      (x) =>
        (scope === "today"
          ? isDue(x)
          : scope === "open"
            ? !x.mastered
            : scope === "mastered"
              ? x.mastered
              : true) &&
        (exam === "all" || x.e.exam === exam),
    );
    const mine = items.filter((x) => exam === "all" || x.e.exam === exam);
    counter.textContent = `오늘 복습 ${mine.filter((x) => isDue(x)).length}개 · 진행 중 ${mine.filter((x) => !x.mastered).length}개 · 익힌 문항 ${mine.filter((x) => x.mastered).length}개${exam === "all" ? "" : ` · ${examName({ exam })} 공간`}`;
    list.replaceChildren(
      ...(shown.length
        ? shown.map(practiceCard)
        : [
            empty(
              scope === "today"
                ? "오늘 복습할 오답이 없어요"
                : scope === "open"
                  ? "복습할 오답이 없어요"
                  : "표시할 문항이 없어요",
              "틀리거나 비운 문항은 다시 풀 때마다 1일 → 3일 → 7일 → 14일 뒤에 돌아오고, 14일 복습까지 맞히면 익힌 문항이 됩니다.",
            ),
          ]),
    );
  };

  function practiceCard(x) {
    const { e, g, q } = x;
    let picked = null;
    const schedule = h("p", { class: "muted small" });
    const choices = h("ol", { class: "choices clickable" });
    const feedback = h("div");
    const drawChoices = () => {
      choices.replaceChildren(
        ...q.choices.map((c, i) =>
          h(
            "li",
            {},
            h(
              "button",
              {
                type: "button",
                class: [
                  "choice",
                  picked !== null && i === q.answer && "correct",
                  picked === i && i !== q.answer && "wrong",
                ],
                disabled: picked !== null,
                onclick: () => {
                  picked = i;
                  drawChoices();
                  const right = i === q.answer;
                  api("notebook", { key: x.key, result: right ? "correct" : "wrong" })
                    .then(({ review }) => {
                      Object.assign(x, review);
                      schedule.textContent = review.mastered
                        ? "14일 복습까지 맞혔어요. 익힌 문항으로 옮겼습니다."
                        : `다음 복습: ${dayText(review.due)} (${review.stage}/${REVIEW_DAYS.length}단계)`;
                    })
                    .catch(() => {});
                  feedback.replaceChildren(
                    h(
                      "p",
                      { class: i === q.answer ? "ok-text" : "error-text" },
                      i === q.answer ? "정답이에요!" : `오답 · 정답은 ${choiceMark(e, q.answer)}`,
                    ),
                    h("div", { class: "explain" }, h("strong", { text: "해설 " }), q.explanation),
                    schedule,
                  );
                },
              },
              h("span", { class: "mark", text: choiceMark(e, i) }),
              h("span", {}, ...richText(c, e.exam === "jlpt")),
            ),
          ),
        ),
      );
    };
    drawChoices();
    const box = card(
      { class: ["note", x.mastered && "is-mastered"] },
      h(
        "div",
        { class: "note-head" },
        h(
          "div",
          {},
          h("strong", { text: partLabel(e, g.part) }),
          h("small", { class: "muted", text: ` · ${e.title} · ${fmtDate(x.at)}` }),
        ),
        h(
          "div",
          { class: "chips" },
          chip(examName(e)),
          x.mastered
            ? chip("익힘", "ok")
            : x.due
              ? chip(`복습 ${x.stage}/${REVIEW_DAYS.length} · ${dayText(x.due)}`, isDue(x) ? "warn" : "")
              : chip("첫 복습", "warn"),
          chip(
            x.mark === null ? "미응답" : `내 답 ${choiceMark(e, x.mark)}`,
            x.mark === null ? "" : "danger",
          ),
        ),
      ),
      ...groupMaterial(g, { small: true, open: false, ja: e.exam === "jlpt" }),
      e.exam === "jlpt" ? questionFigure(e, q, { small: true }) : null,
      isAudioGroup(e, g) && g.segments.length
        ? h(
            "details",
            { class: "script-box" },
            h("summary", {}, icon("headphones", 16), " 듣기 대본 · 음원"),
            ...g.segments.map((s) =>
              h(
                "div",
                { class: "script-line" },
                h("p", { text: s.text }),
                s.audio ? h("audio", { controls: true, preload: "none", src: s.audio }) : null,
              ),
            ),
          )
        : null,
      h(
        "p",
        { class: "q-text", lang: e.exam === "jlpt" ? "ja" : null },
        ...richText(q.question, e.exam === "jlpt"),
      ),
      choices,
      feedback,
      h(
        "div",
        { class: "row end" },
        h("a", { class: "btn btn-ghost btn-sm", href: "#/episode/" + e.id, text: "회차 열기" }),
        button(
          x.mastered ? "다시 복습 목록으로" : "익혔어요",
          async () => {
            await api("notebook", { key: x.key, mastered: !x.mastered });
            x.mastered = !x.mastered;
            draw();
          },
          { small: true, kind: x.mastered ? "" : "primary", iconName: x.mastered ? "refresh" : "check" },
        ),
      ),
    );
    return box;
  }

  page.append(
    h(
      "header",
      { class: "page-head" },
      h(
        "div",
        {},
        h("span", { class: "eyebrow", text: "WRONG ANSWER NOTE" }),
        h("h1", { text: "오답 노트" }),
        counter,
      ),
    ),
    h(
      "div",
      { class: "row wrap" },
      segmented(
        [
          ["today", "오늘 복습"],
          ["open", "진행 중"],
          ["mastered", "익힌 문항"],
          ["all", "전체"],
        ],
        scope,
        (v) => ((scope = v), draw()),
      ),
    ),
    list,
  );
  draw();
}
