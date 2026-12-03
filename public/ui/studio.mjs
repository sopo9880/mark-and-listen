import { groupMaterial } from "./material.mjs";
import {
  h,
  icon,
  card,
  chip,
  button,
  progress,
  toast,
  confirmDialog,
  promptDialog,
  segmented,
  fmtDate,
} from "./dom.mjs";
import { api, loadEpisode, production, onChange, state } from "./api.mjs";
import { isAudioGroup, partLabel, LETTERS, examOf } from "../lib/exams.mjs";
import {
  progressOf,
  examName,
  partsSummary,
  attemptsOf,
  percentOf,
  choiceMark,
  STAGE_LABEL,
  STAGE_KIND,
} from "./model.mjs";

const openGroups = new Map();

// Production studio. Regular builds show progress only: generated questions, answers, scripts and photos stay
// hidden until the exam is over. Test builds add an inspector for checking content and audio.
export async function render(page, { params, go }) {
  const id = params[0];
  const testMode = !!state.testMode;
  let e = await loadEpisode(id);
  let filter = "all";
  const open = openGroups.get(id) ?? new Set();
  openGroups.set(id, open);

  const head = h("div");
  const pipeline = h("div");
  const history = h("div");
  const inspector = h("div", { class: "stack" });

  const reload = async () => {
    e = await loadEpisode(id);
    draw();
  };
  const replaceEpisode = (next) => {
    e = next;
    draw();
  };

  const draw = () => {
    const p = progressOf(e);
    head.replaceChildren(
      h(
        "header",
        { class: "page-head" },
        h(
          "div",
          {},
          h("a", { class: "back", href: "#/library" }, icon("back", 16), "내 회차"),
          h(
            "h1",
            { class: "title-edit" },
            e.title,
            h(
              "button",
              { type: "button", class: "icon-btn", title: "이름 바꾸기", onclick: rename },
              icon("edit", 16),
            ),
          ),
          h(
            "div",
            { class: "chips" },
            chip(examName(e)),
            chip(partsSummary(e)),
            chip(`${p.questions}문항`),
            chip(STAGE_LABEL[p.stage], STAGE_KIND[p.stage]),
            testMode && e.fixed ? chip("고정 대본", "info") : null,
          ),
        ),
        h(
          "div",
          { class: "row" },
          button("", remove, { iconName: "trash", title: "회차 삭제", kind: "ghost" }),
        ),
      ),
    );
    pipeline.replaceChildren(pipelineCard(e, p));
    history.replaceChildren(exportCard(e, p), historyCard(e));
    if (testMode) inspector.replaceChildren(listenCard(e, p), groupsCard(e));
  };

  async function rename() {
    const title = await promptDialog({ title: "회차 이름 바꾸기", value: e.title });
    if (!title) return;
    replaceEpisode(await api("episodes/rename", { id, title }));
  }
  async function remove() {
    const ok = await confirmDialog({
      title: "회차를 삭제할까요?",
      body: "문항, 음원, 응시 기록과 이 회차의 오답 노트가 함께 삭제되며 되돌릴 수 없습니다.",
      confirm: "삭제",
      danger: true,
    });
    if (!ok) return;
    await api("episodes/delete", { id });
    toast("회차를 삭제했습니다.", "ok");
    go("library");
  }

  function pipelineCard(e, p) {
    const mine = production.episodeId === id && production.running;
    const other = production.running && !mine;
    const attempted = e.attempts.length > 0 || !!e.speaking;
    const steps = [
      ["문항 생성 · 자동 검증", `${p.groupsReady} / ${p.groups}`, p.groupsReady === p.groups],
      p.hasAudio
        ? [
            "Live 음원 · 전사 대조",
            p.segments ? `${p.segmentsReady} / ${p.segments}` : "문항 생성 후",
            p.segments > 0 && p.segmentsReady === p.segments,
          ]
        : null,
      ["응시", `${attemptsOf(e).filter((a) => a.phase === "done").length}회 완료`, false],
    ].filter(Boolean);
    const current = steps.findIndex((s) => !s[2]);
    const openAttempt = attemptsOf(e).find((a) => a.phase !== "done");
    const start = (opts) => async () => {
      await production.start(id, opts);
      toast(production.message, "ok");
    };
    let cta;
    if (e.exam === "opic" && p.ready)
      cta = h(
        "div",
        { class: "row" },
        e.speaking?.submittedAt
          ? h(
              "a",
              { class: "btn btn-lg", href: `#/speak-result/${id}` },
              icon("sparkle"),
              h("span", { text: "결과 보기" }),
            )
          : null,
        h(
          "a",
          { class: "btn btn-accent btn-lg", href: `#/speak/${id}` },
          icon("play"),
          h("span", {
            text:
              e.speaking?.startedAt && !e.speaking.submittedAt
                ? "이어서 응시"
                : e.speaking
                  ? "다시 응시하기"
                  : "응시 시작",
          }),
        ),
      );
    else if (openAttempt)
      cta = h(
        "a",
        { class: "btn btn-accent btn-lg", href: `#/exam/${id}/${openAttempt.id}` },
        icon("play"),
        h("span", { text: "이어서 응시" }),
      );
    else if (p.ready)
      cta = button(
        attempted ? "다시 응시하기" : "응시 시작",
        async () => {
          const a = await api("attempt/start", { id });
          go(`exam/${id}/${a.id}`);
        },
        { kind: "accent", iconName: "play" },
      );
    else if (mine)
      cta = button(production.stopRequested ? "멈추는 중…" : "제작 중지", () => production.stop(), {
        iconName: "stop",
        disabled: production.stopRequested,
      });
    else if (p.stage === "failed")
      cta = button("실패 항목 다시 시도", start({ retryFailed: true }), {
        kind: "primary",
        iconName: "refresh",
        disabled: other || attempted,
      });
    else
      cta = button(
        p.groupsReady || p.segmentsReady ? "이어서 생성" : "생성 시작",
        start({ fixed: e.fixed }),
        { kind: "primary", iconName: "sparkle", disabled: other || attempted },
      );
    // Failed items are skipped while others are still pending: offer the retry as soon as anything failed.
    const retry =
      p.failed && !mine && !p.ready && !openAttempt && p.stage !== "failed"
        ? button(`실패 ${p.failed}개 다시 시도`, start({ retryFailed: true }), {
            iconName: "refresh",
            disabled: other || attempted,
          })
        : null;
    const status = mine
      ? production.message
      : other
        ? "다른 회차를 제작 중입니다. 끝난 뒤 시작할 수 있어요."
        : p.ready
          ? "준비가 끝났습니다. 인터넷 없이 응시할 수 있어요. 문항과 정답은 시험을 마친 뒤 복습에서 공개됩니다."
          : p.stage === "failed"
            ? `${p.failed}개 항목을 만들지 못했습니다. 설정(엔진·키·할당량)을 확인한 뒤 다시 시도하세요.`
            : "문항은 만들어지는 대로 다른 AI 호출이 다시 풀어 정답을 확인하고, 음원은 전사와 대본을 대조합니다. 언제든 멈추고 이어갈 수 있어요.";
    return card(
      { class: "pipeline" },
      h(
        "ol",
        { class: "steps" },
        ...steps.map(([label, sub, done], i) =>
          h(
            "li",
            { class: [done && "done", i === current && "current"] },
            h("span", { class: "step-dot" }, done ? icon("check", 14) : String(i + 1)),
            h("div", {}, h("strong", { text: label }), h("small", { text: sub })),
          ),
        ),
      ),
      h(
        "div",
        { class: "pipeline-foot" },
        h(
          "div",
          { class: "pipeline-status" },
          progress(p.percent, 100, p.ready ? "ok" : ""),
          h("small", { class: "muted", text: status }),
          costLine(e),
        ),
        h("div", { class: "row" }, retry, cta),
      ),
    );
  }

  /** Codex calls, tokens and time spent on this episode, and Live narration time. */
  function costLine(e) {
    const c = e.stats?.codex,
      l = e.stats?.live;
    if (!c && !l) return null;
    const k = (n) =>
      n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
    const t = (ms) => {
      const s = Math.round(ms / 1000);
      return s >= 3600
        ? `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`
        : s >= 60
          ? `${Math.floor(s / 60)}분 ${s % 60}초`
          : `${s}초`;
    };
    return h("small", {
      class: "muted cost-line",
      text: [
        c &&
          `Codex ${c.calls}회 · 입력 ${k(c.input)} (캐시 ${k(c.cached)}) · 출력 ${k(c.output)} 토큰 · ${t(c.ms)}`,
        l && `Live 음원 ${l.segments}개 (${l.takes}번 시도) · ${t(l.ms)}`,
      ]
        .filter(Boolean)
        .join("  ·  "),
    });
  }

  /** Downloads: the listening audio as WAV, and printable PDFs of the test book, answer sheet and key. */
  function exportCard(e, p) {
    // OPIc has no paper or answer sheet: the questions are spoken, the answers recorded.
    if (!p.groupsReady || e.exam === "opic") return h("div");
    const audioParts = [
      ...new Set(e.groups.filter((g) => isAudioGroup(e, g) && g.status === "ready").map((g) => g.part)),
    ];
    const fileTitle = e.title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "mark-and-listen";
    const dl = (href, label, name) =>
      h(
        "a",
        { class: "btn btn-sm", href, download: name },
        icon("headphones", 15),
        h("span", { text: label }),
      );
    const pdf = (kind, label) =>
      h(
        "a",
        { class: "btn btn-sm", href: `#/print/${id}/${kind}` },
        icon("book", 15),
        h("span", { text: label }),
      );
    return card(
      {},
      h("div", { class: "card-head" }, h("h2", {}, icon("arrow", 18), " 내보내기")),
      h("p", {
        class: "muted small",
        text:
          p.segments && p.segmentsReady < p.segments
            ? `음원은 준비된 구간(${p.segmentsReady}/${p.segments})만 시험 간격대로 이어 붙입니다.`
            : "음원은 실제 시험처럼 안내·번호·답안 시간 간격까지 넣어 하나의 WAV로 저장합니다. PDF는 인쇄 창에서 ‘PDF로 저장’을 고르세요.",
      }),
      audioParts.length && p.segmentsReady
        ? h(
            "div",
            { class: "row wrap" },
            dl(`/api/export/${id}/listening.wav`, "LC 전체 음원 (WAV)", `${fileTitle} - LC.wav`),
            ...audioParts.map((part) =>
              dl(`/api/export/${id}/part-${part}.wav`, `Part ${part}`, `${fileTitle} - Part ${part}.wav`),
            ),
          )
        : null,
      h(
        "div",
        { class: "row wrap" },
        pdf("paper", "시험지 PDF"),
        pdf("omr", "답안지 PDF"),
        pdf("key", "정답·해설·대본 PDF"),
      ),
    );
  }

  function historyCard(e) {
    const list = attemptsOf(e);
    if (!list.length) return h("div");
    return card(
      {},
      h("div", { class: "card-head" }, h("h2", { text: "응시 기록" })),
      h(
        "div",
        { class: "list" },
        ...list.map((a) => {
          const pct = a.phase === "done" ? percentOf(a) : null;
          return h(
            "div",
            { class: "row-item" },
            h(
              "div",
              { class: "row-main" },
              h("strong", { text: fmtDate(a.startedAt ?? a.createdAt) }),
              h("small", {
                class: "muted",
                text:
                  a.phase === "done"
                    ? `${a.summary?.correct ?? 0} / ${a.summary?.total ?? 0} 정답 · 미응답 ${a.summary?.unsolved ?? 0}`
                    : `${examOf(e).sections[a.phase]?.label ?? a.phase} 영역 진행 중`,
              }),
            ),
            h(
              "div",
              { class: "row-side" },
              a.summary?.pass
                ? chip(a.summary.pass.passed ? "합격" : "불합격", a.summary.pass.passed ? "ok" : "danger")
                : null,
              pct !== null ? h("strong", { class: "score", text: pct + "%" }) : null,
              a.phase === "done"
                ? h("a", { class: "btn btn-sm", href: `#/review/${id}/${a.id}`, text: "복습" })
                : h("a", { class: "btn btn-sm btn-primary", href: `#/exam/${id}/${a.id}`, text: "이어서" }),
              a.phase === "done"
                ? button(
                    "",
                    async () => {
                      if (
                        !(await confirmDialog({
                          title: "이 응시 기록을 삭제할까요?",
                          confirm: "삭제",
                          danger: true,
                        }))
                      )
                        return;
                      replaceEpisode(await api("attempt/delete", { id, attemptId: a.id }));
                    },
                    { iconName: "trash", small: true, kind: "ghost", title: "기록 삭제" },
                  )
                : null,
            ),
          );
        }),
      ),
    );
  }

  // ── Test mode only ────────────────────────────────────────────────────
  function listenCard(e, p) {
    if (!p.hasAudio) return h("div");
    const slot = h("div", { class: "stack" });
    const results = h("div", { class: "check-list" });
    const drawResults = (list) =>
      results.replaceChildren(
        ...(list ?? []).map((r) =>
          h(
            "details",
            { class: ["check-item", r.exact ? "ok" : "bad"], open: !r.exact },
            h(
              "summary",
              {},
              chip(r.exact ? "일치" : "불일치", r.exact ? "ok" : "danger"),
              h("strong", { text: r.label }),
              h("small", { class: "muted", text: `${r.seconds}초` }),
            ),
            r.problems?.length
              ? h("ul", { class: "error-text" }, ...r.problems.map((t) => h("li", { text: t })))
              : null,
            diffView({ exact: r.exact, missing: r.missing, added: r.added, ops: r.ops }, r.transcript),
          ),
        ),
      );
    drawResults(e.listeningCheck?.results);
    const directions = !!e.directions;
    return card(
      { class: "test-card" },
      h(
        "div",
        { class: "card-head" },
        h("h2", {}, icon("headphones", 18), " 실전처럼 한 번에 듣기"),
        chip("테스트 모드", "info"),
      ),
      h("p", {
        class: "muted small",
        text: `시험과 같은 타임라인으로 이어 붙입니다: Part 1·2는 문항마다 5초, Part 3·4는 질문마다 8초 답안 시간, 대화 사이 0.35초${directions ? ", 안내 방송과 문항 번호 포함" : " (안내 방송·문항 번호는 전체 LC 회차에만 들어갑니다)"}.`,
      }),
      h(
        "div",
        { class: "row" },
        button(
          p.segmentsReady ? `전체 듣기 (${p.segmentsReady}/${p.segments} 구간)` : "준비된 음원 없음",
          () =>
            slot.replaceChildren(
              h("audio", {
                controls: true,
                autoplay: true,
                preload: "auto",
                src: `/api/listening/${id}.wav?t=${Date.now()}`,
              }),
            ),
          { kind: "primary", iconName: "play", disabled: !p.segmentsReady },
        ),
        button(
          "합친 음원 검증",
          async () => {
            const list = [];
            for (let index = 0; ; index++) {
              const r = await api("listening-check", { id, index });
              if (r.done) break;
              list.push(r.result);
              drawResults(list);
              toast(`검증 ${index + 1}/${r.total}`, "info", 1200);
            }
            const bad = list.filter((r) => !r.exact).length;
            toast(
              bad ? `문제 ${bad}곳을 찾았습니다.` : "합친 음원의 모든 구간이 대본·타임라인과 맞습니다.",
              bad ? "error" : "ok",
              6000,
            );
          },
          { iconName: "check", disabled: !p.segmentsReady || production.running },
        ),
      ),
      slot,
      results,
    );
  }

  function groupsCard(e) {
    return h(
      "div",
      { class: "groups" },
      h(
        "div",
        { class: "groups-head" },
        h("h2", {}, "문항 · 음원 점검 ", chip("테스트 모드", "info")),
        segmented(
          [
            ["all", "전체"],
            ["failed", "실패"],
          ],
          filter,
          (v) => ((filter = v), draw()),
        ),
      ),
      ...e.groups
        .filter(
          (g) =>
            filter === "all" ||
            g.status === "failed" ||
            (g.segments ?? []).some((s) => s.status === "failed"),
        )
        .map((g) => groupCard(g)),
    );
  }

  function groupCard(g) {
    const audio = isAudioGroup(e, g);
    const segs = g.segments ?? [];
    const details = h("details", {
      class: ["group", g.status === "failed" && "is-failed"],
      open: open.has(g.id),
      ontoggle: () => (details.open ? open.add(g.id) : open.delete(g.id)),
    });
    details.append(
      h(
        "summary",
        {},
        h(
          "div",
          { class: "group-title" },
          h("strong", { text: partLabel(e, g.part) }),
          h("small", {
            class: "muted",
            text: `${g.id} · ${g.count}문항${g.tries ? ` · 시도 ${g.tries}` : ""}`,
          }),
        ),
        h(
          "div",
          { class: "chips" },
          chip(
            g.status === "ready"
              ? g.verified
                ? "자동 검증 통과"
                : "준비"
              : g.status === "failed"
                ? "생성 실패"
                : "대기",
            g.status === "ready" ? "ok" : g.status === "failed" ? "danger" : "",
          ),
          audio && segs.length
            ? chip(
                `음원 ${segs.filter((s) => s.status === "ready").length}/${segs.length}`,
                segs.some((s) => s.status === "failed")
                  ? "danger"
                  : segs.every((s) => s.status === "ready")
                    ? "ok"
                    : "",
              )
            : null,
        ),
      ),
    );
    const fill = () => details.childElementCount === 1 && details.append(groupBody(g));
    if (details.open) fill();
    else details.addEventListener("toggle", () => details.open && fill());
    return details;
  }

  function groupBody(g) {
    const audio = isAudioGroup(e, g);
    const body = h("div", { class: "group-body" });
    if (g.error || (g.lastError && g.status !== "ready"))
      body.append(
        h("p", {
          class: "error-text",
          text: [g.error, g.status !== "ready" && g.lastError && `마지막 내부 오류: ${g.lastError}`]
            .filter(Boolean)
            .join(" · "),
        }),
      );
    body.append(...groupMaterial(g));
    if (g.image || g.graphic)
      body.append(
        g.photoName
          ? h(
              "div",
              { class: "row" },
              h("small", { class: "muted", text: "내장 사진 · " + g.photoName }),
              e.photoPart1 && !e.attempts.length
                ? button(
                    "다른 사진으로 교체",
                    async () => replaceEpisode(await api("episodes/swap-photo", { id, groupId: g.id })),
                    { small: true, iconName: "refresh", kind: "ghost", disabled: production.running },
                  )
                : null,
            )
          : null,
      );
    for (const [i, q] of (g.questions ?? []).entries())
      body.append(
        h(
          "div",
          { class: "q-preview" },
          h("p", { class: "q-text" }, h("b", { text: `Q${i + 1}. ` }), q.question),
          h(
            "ol",
            { class: "choices-preview" },
            ...q.choices.map((c, k) =>
              h(
                "li",
                { class: k === q.answer ? "answer" : "" },
                h("span", { class: "mark", text: choiceMark(e, k) }),
                c,
              ),
            ),
          ),
          h("p", { class: "explain", text: q.explanation }),
        ),
      );
    if (audio && g.segments?.length)
      body.append(h("h4", { text: "Live 음원" }), ...g.segments.map((s) => segmentView(g, s)));
    return body;
  }

  function segmentView(g, s) {
    const box = h("div", { class: ["segment", "seg-" + s.status] });
    box.append(
      h(
        "div",
        { class: "seg-top" },
        chip(s.speaker === "narrator" ? "내레이터" : "화자 " + s.speaker),
        h("small", { class: "muted", text: s.id }),
        s.attempts > 1 ? chip(`${s.attempts}회차 낭독`, "warn") : null,
      ),
      h("p", { class: "script", text: s.text }),
    );
    if (s.status === "ready")
      box.append(
        h("audio", { controls: true, preload: "none", src: s.audio }),
        diffView(s.diff, s.transcript),
      );
    if (s.status === "failed") {
      box.append(h("p", { class: "error-text", text: s.error || "생성 실패" }));
      if (s.lastTake)
        box.append(
          h("small", { class: "muted", text: "마지막 시도 비교" }),
          diffView(s.lastTake.diff, s.lastTake.transcript),
        );
    }
    if (!e.attempts.length && (s.status === "ready" || s.status === "failed"))
      box.append(
        h(
          "div",
          { class: "row" },
          button(
            "이 구간만 다시 낭독",
            async () => {
              await production.start(id, { retrySegment: s.id });
              await reload();
            },
            { small: true, iconName: "refresh", disabled: production.running },
          ),
        ),
      );
    return box;
  }

  let timer;
  const unsubscribe = onChange((what) => {
    if (what !== "production" || production.episodeId !== id) return;
    clearTimeout(timer);
    timer = setTimeout(() => reload().catch(() => {}), 150);
  });
  draw();
  page.append(head, pipeline, history, inspector);
  return () => {
    unsubscribe();
    clearTimeout(timer);
  };
}

const showToken = (t) =>
  t.startsWith("§") ? `(${t[1].toUpperCase()})` : t.endsWith("#") ? t.slice(0, -1) + "번째" : t;

export function diffView(diff, transcript) {
  const wrap = h("div", { class: "diff" });
  if (!diff) {
    wrap.append(h("small", { class: "muted", text: "전사 비교 정보 없음 — 직접 들어 확인하세요." }));
    return wrap;
  }
  wrap.append(
    h(
      "div",
      { class: "diff-head" },
      diff.exact ? chip("전사 일치", "ok") : chip("전사 불일치", "danger"),
      diff.labels?.unconfirmed
        ? chip(`선택지 기호 ${diff.labels.unconfirmed}개 전사 안 됨 · 직접 확인`, "warn")
        : null,
    ),
  );
  if (diff.ops) {
    const line = h("p", { class: "diff-line" });
    for (const op of diff.ops) {
      if (op.type === "equal") line.append(h("span", { text: op.tokens.map(showToken).join(" ") + " " }));
      if (op.missing?.length)
        line.append(
          h("del", { title: "대본에 있지만 들리지 않음", text: op.missing.map(showToken).join(" ") }),
          " ",
        );
      if (op.added?.length)
        line.append(h("ins", { title: "대본에 없는데 들림", text: op.added.join(" ") }), " ");
    }
    wrap.append(line);
  } else if (!diff.exact) {
    wrap.append(
      h(
        "p",
        { class: "diff-line" },
        diff.missing?.length ? h("del", { text: diff.missing.join(" ") }) : null,
        " ",
        diff.added?.length ? h("ins", { text: diff.added.join(" ") }) : null,
      ),
    );
  }
  wrap.append(h("small", { class: "muted transcript", text: "전사: " + (transcript || "없음") }));
  return wrap;
}
