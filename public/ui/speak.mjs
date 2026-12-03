// OPIc speaking test: the interviewer's recorded question plays, the answer is recorded right after it
// (one replay within 5 seconds, as in the real test), 40 minutes in all. Then the result page has the
// answers transcribed (Gemini Live) and rated by Codex.
import { h, icon, card, chip, button, toast, toastError, empty, fmtClock } from "./dom.mjs";
import { api, loadEpisode, sessionToken } from "./api.mjs";
import { OPIC_SECONDS, typeLabel, topicKo, OPIC_GRADES } from "../lib/opic.mjs";
import { questionsOf, readyToTake } from "../lib/exams.mjs";

const RATE = 16000;
export const INTERVIEWER_NAME = "Ellie";

/**
 * The interviewer (our own character): idle with blinks, mouth frames following the question audio's level
 * while she speaks, and a listening face while the answer is recorded.
 */
class Interviewer {
  constructor() {
    const faces = ["idle", "talk", "talk-wide", "listen"];
    const frames = faces.flatMap((f) => [f, f + "-blink"]);
    this.imgs = Object.fromEntries(
      frames.map((f) => [
        f,
        h("img", { src: `img/interviewer/${f}.jpg`, alt: "", draggable: false, class: "frame" }),
      ]),
    );
    this.el = h(
      "div",
      { class: "interviewer" },
      h("div", { class: "portrait" }, ...Object.values(this.imgs)),
      h("small", { text: `Interviewer · ${INTERVIEWER_NAME}` }),
    );
    this.mode = "idle";
    this.face = "idle";
    this.closed = false;
    this.paint();
    this.blinkTimer = setTimeout(() => this.blink(), 1500 + Math.random() * 2000);
  }
  /** The face (mouth/expression) and whether the eyes are closed decide the frame. */
  show(face) {
    this.face = face;
    this.paint();
  }
  paint() {
    const frame = this.face + (this.closed ? "-blink" : "");
    if (this.frame === frame) return;
    this.frame = frame;
    for (const [k, img] of Object.entries(this.imgs)) img.classList.toggle("on", k === frame);
  }
  /** Natural blinks: 100–160 ms, every 2–6.5 s, now and then a double blink; also while talking. */
  blink() {
    const close = (ms, then) => {
      this.closed = true;
      this.paint();
      setTimeout(() => {
        this.closed = false;
        this.paint();
        then?.();
      }, ms);
    };
    const ms = 100 + Math.random() * 60;
    close(ms, Math.random() < 0.18 ? () => setTimeout(() => close(90 + Math.random() * 40), 160) : null);
    this.blinkTimer = setTimeout(() => this.blink(), 2000 + Math.random() * 4500);
  }
  /** Mouth follows the loudness of the playing question. */
  talk(audio) {
    this.mode = "talking";
    this.el.classList.add("talking");
    try {
      this.ctx ??= new AudioContext();
      const source = this.ctx.createMediaElementSource(audio);
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      analyser.connect(this.ctx.destination);
      const data = new Uint8Array(analyser.fftSize);
      const step = () => {
        if (this.mode !== "talking") return;
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
        this.show(peak > 42 ? "talk-wide" : peak > 14 ? "talk" : "idle");
        setTimeout(step, 90);
      };
      this.ctx.resume().catch(() => {});
      step();
    } catch {
      // No analyser: alternate the mouth frames while the audio plays.
      const step = () => {
        if (this.mode !== "talking") return;
        this.show(this.face === "talk" ? "talk-wide" : this.face === "talk-wide" ? "idle" : "talk");
        setTimeout(step, 160);
      };
      step();
    }
  }
  listen() {
    this.mode = "listening";
    this.el.classList.remove("talking");
    this.show("listen");
  }
  idle() {
    this.mode = "idle";
    this.el.classList.remove("talking");
    this.show("idle");
  }
  stop() {
    this.mode = "idle";
    clearTimeout(this.blinkTimer);
    this.ctx?.close().catch(() => {});
  }
}
const MAX_ANSWER = 300; // seconds

/** Microphone capture as 16 kHz mono 16-bit PCM, ready to send as WAV. */
class Recorder {
  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    this.ctx = new AudioContext();
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.node = this.ctx.createScriptProcessor(4096, 1, 1);
    this.chunks = [];
    this.level = 0;
    this.node.onaudioprocess = (ev) => {
      const d = ev.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(d));
      let peak = 0;
      for (let i = 0; i < d.length; i += 16) peak = Math.max(peak, Math.abs(d[i]));
      this.level = peak;
    };
    this.source.connect(this.node);
    this.node.connect(this.ctx.destination);
    this.startedAt = performance.now();
  }
  get seconds() {
    return this.startedAt ? (performance.now() - this.startedAt) / 1000 : 0;
  }
  async stop() {
    if (!this.ctx) return null;
    const rate = this.ctx.sampleRate;
    this.node.disconnect();
    this.source.disconnect();
    for (const t of this.stream.getTracks()) t.stop();
    await this.ctx.close().catch(() => {});
    this.ctx = null;
    return toWav(this.chunks, rate);
  }
  cancel() {
    if (!this.ctx) return;
    this.node.disconnect();
    this.source.disconnect();
    for (const t of this.stream.getTracks()) t.stop();
    this.ctx.close().catch(() => {});
    this.ctx = null;
  }
}

function toWav(chunks, rate) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const ratio = rate / RATE;
  const n = Math.floor(total / ratio);
  const out = new Int16Array(n);
  let ci = 0,
    off = 0;
  const all = new Float32Array(total);
  for (const c of chunks) {
    all.set(c, ci);
    ci += c.length;
  }
  for (let i = 0; i < n; i++) {
    // Average over each output sample's span (a simple low-pass before downsampling).
    const a = Math.floor(i * ratio),
      b = Math.min(total, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let k = a; k < b; k++) sum += all[k];
    const v = b > a ? sum / (b - a) : 0;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    off++;
  }
  const buf = new ArrayBuffer(44 + out.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + out.length * 2, true);
  str(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, out.length * 2, true);
  new Int16Array(buf, 44).set(out);
  return new Blob([buf], { type: "audio/wav" });
}

async function upload(e, q, blob) {
  const r = await fetch(`/api/opic/answer?id=${e.id}&q=${encodeURIComponent(q.id)}`, {
    method: "POST",
    headers: { "Content-Type": "audio/wav", "X-Mark-Session": sessionToken() },
    body: blob,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(data.error || "녹음을 저장하지 못했습니다.");
  return data.answer;
}

const segOf = (e, q) =>
  e.groups.flatMap((g) => g.segments ?? []).find((s) => s.q === Number(q.id.split("-q")[1]) - 1);

export async function render(page, { params, go }) {
  const id = params[0];
  let e = await loadEpisode(id);
  if (e.exam !== "opic") return go("episode/" + id);
  const qs = questionsOf(e);
  page.classList.add("speak-page", "space-opic");

  if (!e.speaking?.startedAt || e.speaking.submittedAt) return intro();
  return run();

  function intro() {
    const meter = h("div", { class: "mic-meter" }, h("span"));
    let testRec = null;
    const micTest = button(
      "마이크 확인",
      async () => {
        if (testRec) return;
        testRec = new Recorder();
        try {
          await testRec.start();
        } catch {
          testRec = null;
          toast("마이크를 쓸 수 없어요. 시스템 설정에서 마이크 권한을 허용하세요.", "danger");
          return;
        }
        const t0 = Date.now();
        const tick = () => {
          if (!testRec) return;
          meter.firstChild.style.width = Math.min(100, Math.round(testRec.level * 160)) + "%";
          if (Date.now() - t0 < 4000) requestAnimationFrame(tick);
          else {
            const r = testRec;
            testRec = null;
            r.stop().then((blob) => {
              new Audio(URL.createObjectURL(blob)).play();
              toast("방금 녹음한 소리를 들려드려요.", "ok");
            });
          }
        };
        tick();
      },
      { iconName: "mic" },
    );
    page.replaceChildren(
      h(
        "div",
        { class: "speak-intro" },
        card(
          {},
          h(
            "div",
            { class: "card-head" },
            h("h2", { text: e.title }),
            chip(`난이도 ${e.config.level}`, "info"),
          ),
          h(
            "ul",
            { class: "plain-list" },
            h("li", {
              text: `질문 ${qs.length}개 · 전체 40분. 문항별 시간 제한은 없지만 시간 배분은 직접 해야 해요.`,
            }),
            h("li", { text: "질문은 화면에 글로 나오지 않고 면접관 음성으로만 나와요." }),
            h("li", {
              text: "질문이 끝나면 바로 녹음이 시작돼요. 끝나고 5초 안에 한 번만 다시 들을 수 있어요.",
            }),
            h("li", { text: "답을 마치면 '다음'을 누르세요. 1번 자기소개는 실제 시험처럼 평가에서 빠져요." }),
            h("li", {
              text: "끝나면 답변을 Gemini Live로 전사하고 Codex가 추정 등급과 피드백을 써요. 실제 OPIc 등급과 다를 수 있어요.",
            }),
          ),
          h("div", { class: "row wrap" }, micTest, meter),
          e.speaking?.evaluation
            ? h("p", { class: "muted small", text: `지난 결과: ${e.speaking.evaluation.grade}` })
            : null,
          h(
            "div",
            { class: "row end" },
            h("a", { class: "btn", href: "#/episode/" + e.id, text: "회차로 돌아가기" }),
            e.speaking?.submittedAt
              ? h("a", { class: "btn", href: "#/speak-result/" + e.id, text: "지난 결과 보기" })
              : null,
            button(
              e.speaking?.submittedAt ? "다시 응시하기" : "응시 시작",
              async () => {
                if (!readyToTake(e)) throw Error("질문 생성과 낭독이 끝나야 응시할 수 있어요.");
                e = await api("opic/start", { id });
                run();
              },
              { kind: "accent", iconName: "play" },
            ),
          ),
        ),
      ),
    );
  }

  function run() {
    let index = qs.findIndex((q) => !e.speaking.answers[q.id]);
    if (index < 0) index = qs.length;
    let rec = null,
      audio = null,
      replayUntil = 0,
      replayed = false,
      phase = "idle",
      timer = null,
      saving = false;
    const clock = h("strong", { class: "speak-clock" });
    const status = h("p", { class: "speak-status" });
    const meter = h("div", { class: "mic-meter" }, h("span"));
    const replay = button("다시 듣기", () => playQuestion(true), { iconName: "refresh" });
    const next = button("다음", () => void finishAnswer().catch(toastError), {
      kind: "primary",
      iconName: "arrow",
    });
    const counter = h("span", { class: "chip" });
    const interviewer = new Interviewer();
    const avatar = interviewer.el;

    const left = () => Math.max(0, OPIC_SECONDS - (Date.now() - e.speaking.startedAt) / 1000);
    const tick = () => {
      clock.textContent = fmtClock(left() * 1000);
      if (rec && phase === "recording") {
        meter.firstChild.style.width = Math.min(100, Math.round(rec.level * 160)) + "%";
        status.textContent = `녹음 중 · ${fmtClock(rec.seconds * 1000)}`;
        if (rec.seconds >= MAX_ANSWER) void finishAnswer().catch(toastError);
      }
      replay.disabled = replayed || phase !== "recording" || Date.now() > replayUntil;
      if (left() <= 0 && phase !== "done") void submit(true);
    };

    async function playQuestion(again = false) {
      const q = qs[index];
      if (again) {
        if (replayed || Date.now() > replayUntil) return;
        replayed = true;
        rec?.cancel();
        rec = null;
      }
      phase = "question";
      next.disabled = true;
      status.textContent = again ? "질문을 한 번 더 들려드려요…" : "질문을 듣고 있어요…";
      const seg = segOf(e, q);
      audio?.pause();
      audio = new Audio(seg.audio);
      interviewer.talk(audio);
      audio.onended = () => void startRecording().catch(toastError);
      audio.onerror = () => void startRecording().catch(toastError);
      await audio.play().catch(() => startRecording());
    }

    async function startRecording() {
      interviewer.listen();
      rec = new Recorder();
      try {
        await rec.start();
      } catch {
        rec = null;
        phase = "idle";
        status.textContent = "마이크를 쓸 수 없어요. 권한을 허용한 뒤 다시 시도하세요.";
        return;
      }
      phase = "recording";
      if (!replayed) replayUntil = Date.now() + 5000;
      next.disabled = false;
    }

    async function finishAnswer() {
      if (saving || phase !== "recording") return;
      saving = true;
      next.disabled = true;
      phase = "saving";
      status.textContent = "답변 저장 중…";
      try {
        const blob = await rec.stop();
        rec = null;
        const q = qs[index];
        const answer = await upload(e, q, blob);
        e.speaking.answers[q.id] = answer;
        index++;
        replayed = false;
        replayUntil = 0;
        interviewer.idle();
        if (index >= qs.length) return submit(false);
        draw();
        await playQuestion();
      } finally {
        saving = false;
      }
    }

    async function submit(timeUp) {
      if (phase === "done") return;
      phase = "done";
      clearInterval(timer);
      audio?.pause();
      if (rec) {
        const blob = await rec.stop().catch(() => null);
        rec = null;
        if (blob && index < qs.length) await upload(e, qs[index], blob).catch(() => {});
      }
      await api("opic/submit", { id });
      if (timeUp) toast("40분이 지나 시험을 마쳤어요.", "warn");
      go("speak-result/" + id);
    }

    function draw() {
      const q = qs[index];
      counter.textContent = `${index + 1} / ${qs.length}`;
      page.replaceChildren(
        h(
          "div",
          { class: "speak-run" },
          h(
            "div",
            { class: "speak-top" },
            h("span", { class: "muted", text: e.title }),
            counter,
            h("span", { class: "speak-clock-wrap" }, icon("clock", 16), clock),
          ),
          card(
            { class: "speak-stage" },
            avatar,
            h("h2", { text: `Question ${index + 1}` }),
            h("p", { class: "muted small", text: q.set === 0 ? "자기소개" : `세트 ${q.set}` }),
            status,
            meter,
            h("div", { class: "row center" }, replay, next),
          ),
          h(
            "div",
            { class: "row end" },
            button(
              "시험 끝내기",
              async () => {
                if (confirmEnd()) await submit(false);
              },
              { small: true, iconName: "stop" },
            ),
          ),
        ),
      );
    }
    const confirmEnd = () =>
      window.confirm("지금 끝내면 남은 문항은 답하지 않은 것으로 평가됩니다. 끝낼까요?");

    if (index >= qs.length) return submit(false);
    draw();
    tick();
    timer = setInterval(tick, 250);
    const startBtn = button("질문 듣기", () => void playQuestion().catch(toastError), {
      kind: "accent",
      iconName: "play",
    });
    status.replaceChildren(startBtn);
    // The page is left: stop the microphone and the timer.
    const stopAll = () => {
      clearInterval(timer);
      audio?.pause();
      rec?.cancel();
      interviewer.stop();
      window.removeEventListener("hashchange", stopAll);
    };
    window.addEventListener("hashchange", stopAll);
  }
}

/** Result: answers, transcripts and Codex's estimate. Evaluation starts by itself the first time. */
export async function renderResult(page, { params }) {
  const id = params[0];
  let e = await loadEpisode(id);
  page.classList.add("space-opic");
  const sp = e.speaking;
  if (!sp?.submittedAt) {
    page.append(empty("아직 응시 결과가 없어요", "응시를 마치면 여기에서 등급과 피드백을 볼 수 있어요."));
    return;
  }
  const qs = questionsOf(e);
  const evalArea = h("div", { class: "stack" });
  const evaluate = async () => {
    evalArea.replaceChildren(
      card(
        {},
        h("p", {
          text: "답변을 Gemini Live로 전사하고 Codex가 평가하고 있어요. 문항 수에 따라 1~3분 걸려요…",
        }),
        h("div", { class: "progress indeterminate" }, h("span")),
      ),
    );
    try {
      e = await api("opic/evaluate", { id });
      draw();
    } catch (err) {
      evalArea.replaceChildren(
        card(
          {},
          h("p", { class: "error-text", text: err.message }),
          button("다시 평가하기", () => void evaluate(), { kind: "primary", iconName: "refresh" }),
        ),
      );
    }
  };
  const draw = () => {
    const ev = e.speaking.evaluation;
    evalArea.replaceChildren(
      ev
        ? card(
            { class: "opic-grade" },
            h(
              "div",
              { class: "grade-row" },
              h("div", { class: "grade-big", text: ev.grade }),
              h(
                "div",
                { class: "stack" },
                h("strong", { text: "추정 등급" }),
                h(
                  "div",
                  { class: "grade-scale" },
                  ...OPIC_GRADES.map((g) => h("span", { class: [g === ev.grade && "on"], text: g })),
                ),
                h("p", { text: ev.summary }),
              ),
            ),
            h(
              "div",
              { class: "two-col" },
              h(
                "div",
                {},
                h("h3", { text: "잘한 점" }),
                h("ul", {}, ...ev.strengths.map((x) => h("li", { text: x }))),
              ),
              h(
                "div",
                {},
                h("h3", { text: "고칠 점" }),
                h("ul", {}, ...ev.improve.map((x) => h("li", { text: x }))),
              ),
            ),
            h("p", {
              class: "muted small",
              text: "자동 전사와 AI 평가로 낸 추정치예요. 발음·억양은 전사에 드러나지 않아 실제 등급과 다를 수 있어요.",
            }),
          )
        : card(
            {},
            h("h3", { text: "AI 피드백 받기" }),
            h("p", {
              class: "muted small",
              text: "누르면 녹음한 답변을 Gemini Live로 보내 글로 옮기고, 그 글과 질문을 Codex로 보내 추정 등급과 피드백을 받아요. 누르기 전에는 아무 데도 보내지 않아요.",
            }),
            h(
              "div",
              { class: "row" },
              button("AI 피드백 받기", () => void evaluate(), { kind: "primary", iconName: "sparkle" }),
            ),
          ),
    );
    list.replaceChildren(...qs.map(item));
  };
  const item = (q, i) => {
    const a = e.speaking.answers[q.id];
    const fb = e.speaking.evaluation?.perQuestion?.find((x) => x.no === q.no);
    const seg = segOf(e, q);
    return card(
      { class: "opic-item" },
      h(
        "div",
        { class: "card-head" },
        h("h3", { text: `Q${q.no} · ${typeLabel(q.type)}` }),
        q.topic ? chip(topicKo(q.topic)) : null,
      ),
      h("p", { class: "opic-question", lang: "en", text: q.question }),
      seg?.audio ? h("audio", { controls: true, preload: "none", src: seg.audio }) : null,
      q.tip ? h("p", { class: "muted small", text: "포인트 · " + q.tip }) : null,
      h("h4", { text: a ? `내 답변 · ${Math.round(a.duration)}초` : "내 답변 · 없음" }),
      a ? h("audio", { controls: true, preload: "none", src: a.audio }) : null,
      a?.transcript
        ? h("p", { class: "transcript", lang: "en", text: a.transcript })
        : a && a.transcript === ""
          ? h("p", { class: "muted small", text: "말소리가 거의 녹음되지 않았어요." })
          : a?.sttError
            ? h("p", { class: "error-text small", text: `전사 실패: ${a.sttError}` })
            : null,
      fb
        ? h(
            "div",
            { class: "explain" },
            h("p", { text: fb.comment }),
            fb.fix ? h("p", {}, h("strong", { text: "고치기 " }), fb.fix) : null,
            fb.better ? h("p", { lang: "en" }, h("strong", { text: "이렇게 말해 보기 " }), fb.better) : null,
          )
        : null,
      h(
        "details",
        {},
        h("summary", { text: "모범 답변 보기" }),
        h("p", { lang: "en", class: "transcript", text: q.sample }),
      ),
    );
  };
  const list = h("div", { class: "stack" });
  // Earlier tries keep their own recordings and results.
  const history = () => {
    const past = e.speakingHistory ?? [];
    if (!past.length) return null;
    return card(
      {},
      h("h3", { text: `이전 응시 ${past.length}회` }),
      ...past
        .map((sp, i) =>
          h(
            "details",
            {},
            h("summary", {
              text: `${i + 1}회차 · ${new Date(sp.startedAt).toLocaleString("ko-KR")} · ${sp.evaluation ? "추정 " + sp.evaluation.grade : "AI 피드백 없음"}`,
            }),
            ...qs.map((q) => {
              const a = sp.answers?.[q.id];
              return h(
                "div",
                { class: "stack" },
                h("small", {
                  class: "muted",
                  text: `Q${q.no} · ${a ? Math.round(a.duration) + "초" : "답변 없음"}`,
                }),
                a ? h("audio", { controls: true, preload: "none", src: a.audio }) : null,
                a?.transcript ? h("p", { class: "transcript", lang: "en", text: a.transcript }) : null,
              );
            }),
          ),
        )
        .reverse(),
    );
  };
  page.append(
    h(
      "div",
      { class: "page-head" },
      h("div", {}, h("h1", { text: "OPIc 결과" }), h("p", { class: "muted", text: e.title })),
      h(
        "div",
        { class: "row" },
        h(
          "a",
          { class: "btn", href: "#/speak/" + id },
          icon("refresh", 16),
          h("span", { text: "다시 응시" }),
        ),
      ),
    ),
    evalArea,
    list,
    history(),
  );
  draw();
}
