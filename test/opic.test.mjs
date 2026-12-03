import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanSurvey, opicPlan, cleanGrade, OPIC_SURVEY } from "../public/lib/opic.mjs";
import { opicLevel, cleanStudy } from "../public/lib/study.mjs";
import { readyToTake } from "../public/lib/exams.mjs";
import { opicPrompt, parseOpicGroup, evaluationPrompt, parseEvaluation } from "../src/opic-content.mjs";
import { transcribeWithGeminiLive } from "../src/gemini-transcribe.mjs";
import { wavFromPcm } from "../src/gemini-live.mjs";
import { EpisodeStore } from "../src/episode-store.mjs";
import { buildServer } from "../src/server.mjs";

const SURVEY = [
  "work-none",
  "student-degree",
  "home-family",
  "movies",
  "park",
  "cafe",
  "music",
  "cooking",
  "reading",
  "walking",
  "jogging",
  "gym",
  "domestic",
  "abroad",
  "stay-home",
];
const tone = (seconds, amp = 8000, rate = 16000) => {
  const n = Math.round(seconds * rate);
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round(amp * Math.sin(i / 5)), i * 2);
  return wavFromPcm([pcm], pcm.length, rate);
};
const sample = (n) =>
  JSON.stringify({
    questions: Array.from({ length: n }, (_, i) => ({
      no: i + 1,
      question: `Question ${i + 1}: tell me about something you like and why you like it.`,
      tip: "구체적인 예를 드세요",
      sample: "I really like going to the park near my house because it is quiet and green.",
    })),
  });

test("survey and self-assessment decide the 12- or 15-question structure", () => {
  assert.throws(() => cleanSurvey(["movies"]), /하나를 고르세요/);
  assert.throws(() => cleanSurvey(SURVEY.slice(0, 10)), /12개 이상/);
  assert.equal(cleanSurvey(SURVEY).length, 15);
  const low = opicPlan(cleanSurvey(SURVEY), 2, () => 0.3);
  assert.equal(low.length, 12);
  assert.equal(low[0].type, "intro");
  assert.deepEqual(
    low.slice(10).map((p) => p.type),
    ["roleplay-ask", "roleplay-experience"],
  );
  const high = opicPlan(cleanSurvey(SURVEY), 5, () => 0.3);
  assert.equal(high.length, 15);
  assert.deepEqual(
    high.slice(10, 13).map((p) => p.type),
    ["roleplay-ask", "roleplay-solve", "roleplay-experience"],
  );
  assert.deepEqual(
    high.slice(13).map((p) => p.type),
    ["compare", "issue"],
  );
  assert.equal(high[7].topic.kind, "unexpected", "set 3 is an unexpected topic");
  assert.equal(high[1].topic.kind, "survey");
  assert.ok(OPIC_SURVEY.every((g) => g.items.length >= 3));
  assert.equal(cleanGrade("AL", 2), "IM2", "low forms cannot rate above IM2");
  assert.equal(cleanGrade("IH", 5), "IH");
  assert.equal(cleanGrade("B2", 5), null);
  assert.equal(cleanStudy({ goals: { opic: { target: "IH" } } }).goals.opic.target, "IH");
});

test("Codex writes the interview; each question is one female-voice narration", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ml-opic-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await new EpisodeStore(root).init();
  const e = await store.create({ exam: "opic", config: { level: 4, survey: SURVEY } });
  assert.equal(e.groups.length, 1);
  assert.equal(e.groups[0].count, 15);
  await assert.rejects(store.create({ exam: "opic", config: { level: 7, survey: SURVEY } }), /난이도/);
  const prompt = opicPrompt(e);
  assert.match(prompt, /exactly 15 items/);
  assert.match(prompt, /Role-play/);
  const g = parseOpicGroup(sample(15), e.groups[0], e);
  assert.equal(g.questions[0].type, "intro");
  assert.equal(g.segments.length, 15);
  assert.deepEqual([g.segments[3].speaker, g.segments[3].q, g.segments[3].role], ["F", 3, "question"]);
  assert.throws(() => parseOpicGroup(sample(14), e.groups[0], e), /문항 수/);
  const ko = JSON.parse(sample(15));
  ko.questions[2].question = "좋아하는 것을 말해 주세요.";
  assert.throws(() => parseOpicGroup(ko, e.groups[0], e), /질문 형식/);

  const ev = evaluationPrompt(
    { ...e, groups: [g] },
    { [g.questions[1].id]: { duration: 62, transcript: "I go to the park." } },
  );
  assert.match(ev, /Answer \(62 s\): I go to the park\./);
  assert.match(ev, /\(no answer recorded\)/);
  const parsed = parseEvaluation(
    '```json\n{"grade":"im 2","summary":"s","strengths":["a"],"improve":["b"],"perQuestion":[{"no":2,"comment":"c","fix":"f","better":"x"}]}\n```',
    e,
  );
  assert.equal(parsed.grade, "IM2");
  assert.equal(parsed.perQuestion[0].no, 2);
  assert.throws(() => parseEvaluation('{"grade":"Z"}', e), /등급/);
});

class FakeSocket extends EventTarget {
  sent = [];
  send(v) {
    this.sent.push(JSON.parse(v));
  }
  close() {}
  emit(v) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(v) }));
  }
}

test("Gemini Live transcription: one manual activity of PCM, input transcription collected", async () => {
  const socket = new FakeSocket();
  const promise = transcribeWithGeminiLive({
    model: "gemini-mock-live",
    apiKey: "KEY",
    wav: tone(2.5),
    quietMs: 20,
    webSocketFactory: () => socket,
  });
  socket.dispatchEvent(new Event("open"));
  const setup = socket.sent[0].setup;
  assert.deepEqual(setup.inputAudioTranscription, {});
  assert.equal(setup.realtimeInputConfig.automaticActivityDetection.disabled, true);
  socket.emit({ setupComplete: {} });
  assert.ok(socket.sent[1].realtimeInput.activityStart);
  const audio = socket.sent.filter((m) => m.realtimeInput?.audio);
  assert.equal(audio.length, 3, "one-second chunks");
  assert.equal(audio[0].realtimeInput.audio.mimeType, "audio/pcm;rate=16000");
  assert.ok(socket.sent.at(-1).realtimeInput.activityEnd);
  socket.emit({ serverContent: { inputTranscription: { text: "I usually go " } } });
  socket.emit({ serverContent: { inputTranscription: { text: "jogging   in the morning." } } });
  socket.emit({ serverContent: { turnComplete: true } });
  assert.equal((await promise).transcript, "I usually go jogging in the morning.");
});

test("server: start, record, submit, transcribe and rate an OPIc interview", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ml-opic-srv-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const updater = { status: async () => ({ supported: false }), executable: async () => null };
  let rated = "";
  const codex = async ({ prompt }) => {
    if (prompt.includes("OPIc rater")) {
      rated = prompt;
      return JSON.stringify({
        grade: "IH",
        summary: "좋아요",
        strengths: ["유창함"],
        improve: ["시제"],
        perQuestion: [],
      });
    }
    return sample(12);
  };
  const live = async ({ prompt }) => ({
    wav: tone(Math.max(1, prompt.length / 15), 8000, 24000),
    transcript: prompt,
  });
  const heard = [];
  const transcriber = async ({ wav }) => {
    heard.push(wav.length);
    return { transcript: "I like walking in the park." };
  };
  const { server } = await buildServer({
    root,
    updater,
    autoUpdate: false,
    codex,
    live,
    transcriber,
    models: async () => [{ id: "gemini-mock-live" }],
  });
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
  const answer = (id, q, wav) =>
    fetch(`${base}/api/opic/answer?id=${id}&q=${q}`, {
      method: "POST",
      headers: { "Content-Type": "audio/wav", "X-Mark-Session": token },
      body: wav,
    });
  await post("settings", {
    keyProvider: "gemini",
    apiKey: "MOCK-KEY",
    liveProvider: "gemini",
    liveModel: "gemini-mock-live",
  });
  await post("models", { provider: "gemini" });
  const { data: e } = await post("episodes", {
    exam: "opic",
    title: "모의",
    config: { level: 2, survey: SURVEY },
  });
  assert.equal((await post("opic/start", { id: e.id })).status, 409, "not ready yet");
  let r;
  do r = await post("produce", { id: e.id });
  while (r.data.more);
  assert.ok(readyToTake(r.data.episode));
  const qs = r.data.episode.groups[0].questions;
  assert.equal((await answer(e.id, qs[0].id, tone(1))).status, 409, "no test running");
  assert.equal((await post("opic/start", { id: e.id })).status, 200);
  assert.equal((await answer(e.id, qs[0].id, Buffer.from("nope"))).status, 400);
  assert.equal((await answer(e.id, qs[0].id, tone(3))).status, 200);
  assert.equal((await answer(e.id, qs[0].id, tone(4))).status, 409, "an answer is never replaced");
  assert.equal((await answer(e.id, qs[1].id, tone(2, 10))).status, 200, "a silent answer is still saved");
  assert.equal((await post("opic/evaluate", { id: e.id })).status, 409, "submit first");
  await post("opic/submit", { id: e.id });
  const done = await post("opic/evaluate", { id: e.id });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(heard.length, 1, "silence is not sent for transcription");
  const sp = done.data.speaking;
  assert.equal(sp.answers[qs[0].id].transcript, "I like walking in the park.");
  assert.equal(sp.answers[qs[1].id].transcript, "");
  assert.equal(sp.evaluation.grade, "IM2", "level 2 form is capped at IM2");
  assert.match(rated, /Q3 .*\nAnswer \(0 s\): \(no answer recorded\)/);
  const audio = await fetch(base + sp.answers[qs[0].id].audio);
  assert.equal(audio.status, 200);
  // A new try keeps the earlier result and recordings.
  const firstAudio = sp.answers[qs[0].id].audio;
  const firstBytes = Buffer.from(await (await fetch(base + firstAudio)).arrayBuffer());
  const again = await post("opic/start", { id: e.id });
  assert.equal(again.data.speakingHistory[0].evaluation.grade, "IM2");
  assert.equal(opicLevel([again.data]).grade, "IM2");
  assert.equal(again.data.speaking.try, 2);
  assert.equal((await answer(e.id, qs[0].id, tone(6))).status, 200);
  const now = (await (await fetch(`${base}/api/library`)).json()).episodes.find((x) => x.id === e.id);
  assert.notEqual(now.speaking.answers[qs[0].id].audio, firstAudio);
  const kept = Buffer.from(await (await fetch(base + firstAudio)).arrayBuffer());
  assert.ok(kept.equals(firstBytes), "the first try's recording is unchanged");
});

test("transcription reads binary (Blob) frames and falls back to automatic activity detection", async () => {
  const sockets = [];
  const promise = transcribeWithGeminiLive({
    model: "gemini-mock-live",
    apiKey: "KEY",
    wav: tone(1),
    quietMs: 20,
    webSocketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      queueMicrotask(() => s.dispatchEvent(new Event("open")));
      return s;
    },
  });
  const blob = (v) => new MessageEvent("message", { data: new Blob([JSON.stringify(v)]) });
  await new Promise((r) => setTimeout(r, 5));
  // The first (manual-activity) session is rejected; the second uses automatic detection.
  sockets[0].dispatchEvent(blob({ error: { code: 400, message: "bad" } }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sockets.length, 2);
  assert.equal(sockets[0].binaryType, "arraybuffer");
  assert.equal(sockets[1].sent[0].setup.realtimeInputConfig, undefined);
  sockets[1].dispatchEvent(blob({ setupComplete: {} }));
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(sockets[1].sent.at(-1), { realtimeInput: { audioStreamEnd: true } });
  sockets[1].dispatchEvent(blob({ serverContent: { inputTranscription: { text: "Hello there." } } }));
  sockets[1].dispatchEvent(blob({ serverContent: { turnComplete: true } }));
  assert.equal((await promise).transcript, "Hello there.");
});
