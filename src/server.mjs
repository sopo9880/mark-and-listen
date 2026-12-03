import { APP_VERSION, createAppUpdater } from "./app-update.mjs";
import { UPDATE_PUBLIC_KEY } from "./update-trust.mjs";
import {
  attachPhotos,
  attachLibraryPhotos,
  createPhotoQuestion,
  decodePack,
  photoPath,
} from "./photo-pilot.mjs";
import { PhotoLibrary } from "./photo-library.mjs";
import { verifiedNarration, transcriptDiff } from "./narration.mjs";
import { solvePrompt, checkAnswers } from "./verify.mjs";
import { TEST_MODE } from "./build-info.mjs";
import { createSecretStore } from "./secrets.mjs";
import { transcribeWav, plausibleDuration } from "./stt.mjs";
import { codexModels } from "./codex-models.mjs";
import { analysisPrompt, parseAnalysis } from "./analysis.mjs";
import {
  pickBatch,
  batchPrompt,
  parseBatch,
  solveBatchPrompt,
  checkBatch,
  repairPrompt,
  applyRepair,
} from "./batch.mjs";
import { DirectionBundle } from "./directions.mjs";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile, mkdir, stat, rename } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join, extname, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { EpisodeStore, notebookEntries, validateWav } from "./episode-store.mjs";
import {
  isAudioGroup,
  audioTimeline,
  isFullListening,
  questionsOf,
  readyToTake,
} from "../public/lib/exams.mjs";
import { advanceAttempt, isOpen } from "../public/lib/attempt.mjs";
import { groupPrompt, parseGroup, fixedGroup } from "./episode-content.mjs";
import { jlptPrompt, parseJlptGroup, jlptSolvePrompt } from "./jlpt-content.mjs";
import { createCodexUpdater } from "./codex-updater.mjs";
import { generateWithCodex, codexLoginStatus, codexBrowserLogin } from "./codex-engine.mjs";
import { generateWithProvider } from "./providers.mjs";
import { listLiveModels, listTextModels, credentials } from "./live-models.mjs";
import { wavFromPcm } from "./gemini-live.mjs";
import { createGeminiLivePool } from "./gemini-live-pool.mjs";
import { auditionWithOpenAILive } from "./openai-live.mjs";
import { nextReview, cleanStudy, daysUntil } from "../public/lib/study.mjs";
import {
  validateRoute,
  advanceRoute,
  dailyPlan,
  skillStats,
  trapsFrom,
  isDay,
} from "../public/lib/route.mjs";
import { routePrompt, parseRouteJson } from "./route.mjs";
import { askPrompt, parseAsk } from "./ask.mjs";
import { opicPrompt, parseOpicGroup, evaluationPrompt, parseEvaluation } from "./opic-content.mjs";
import { transcribeWithGeminiLive } from "./gemini-transcribe.mjs";
export const VERSION = APP_VERSION;
const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const BUNDLED_PHOTOS = fileURLToPath(new URL("../assets/part1-photos/", import.meta.url));
const BUNDLED_JLPT = fileURLToPath(new URL("../assets/jlpt-images/", import.meta.url));
const BUNDLED_DIRECTIONS = fileURLToPath(new URL("../assets/directions/", import.meta.url));
const dataRoot = () =>
  process.env.MARK_LISTEN_DATA ||
  join(
    process.platform === "win32" ? process.env.LOCALAPPDATA || homedir() : join(homedir(), ".local", "share"),
    "mark-and-listen",
  );
const fail = (status, message) => Object.assign(Error(message), { status });
/** True when a recorded answer holds no speech (peak below about −40 dBFS). */
function isSilent(wav) {
  let peak = 0;
  for (let i = 44; i + 1 < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
  return peak < 330;
}
const json = async (req) => {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw fail(415, "JSON 필요");
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4_000_000) throw fail(413, "요청 크기 초과");
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts));
  } catch {
    throw fail(400, "JSON 오류");
  }
};
/** Linear resampling of 16-bit mono PCM (used only when a bundled clip and Live audio differ in rate). */
function resample(pcm, from, to) {
  if (from === to) return pcm;
  const n = Math.floor(((pcm.length / 2) * to) / from);
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const x = (i * from) / to,
      k = Math.floor(x),
      f = x - k;
    const a = pcm.readInt16LE(Math.min(k, pcm.length / 2 - 1) * 2),
      b = pcm.readInt16LE(Math.min(k + 1, pcm.length / 2 - 1) * 2);
    out.writeInt16LE(Math.round(a + (b - a) * f), i * 2);
  }
  return out;
}

/** Joins timeline entries into one WAV, keeping each entry at its exam start time (gaps become silence). */
export async function joinTimeline(store, e, entries, directions) {
  if (!entries.length) throw Object.assign(Error("준비된 듣기 음원이 없습니다."), { status: 409 });
  const chunks = [];
  let rate = 0,
    size = 0,
    at = entries[0].start;
  for (const seg of entries) {
    const wav =
      seg.kind === "direction"
        ? await directions.read(seg.key)
        : await readFile(await store.audio(e.id, seg.id));
    const r = validateWav(wav);
    rate ||= r;
    const gap = Math.max(0, Math.round((seg.start - at) * rate)) * 2;
    if (gap) {
      chunks.push(Buffer.alloc(gap));
      size += gap;
    }
    const pcm = resample(wav.subarray(44), r, rate);
    chunks.push(pcm);
    size += pcm.length;
    at = seg.start + pcm.length / 2 / rate;
  }
  return wavFromPcm(chunks, size, rate);
}

/** Test mode: the whole listening section as one WAV, with the same pauses the exam timeline uses. */
export async function listeningWav(store, e, directions) {
  return joinTimeline(
    store,
    e,
    audioTimeline(e).filter((s) => s.status === "ready"),
    directions,
  );
}

/** Consecutive timeline entries of one question group (or one run of directions), for chunked re-transcription. */
/** Export: the listening section (or one part) as one WAV with the exam's pauses and directions. */
export async function exportWav(store, e, directions, part = null) {
  const partOf = new Map(e.groups.map((g) => [g.id, g.part]));
  const entries = audioTimeline(e).filter((x) => {
    if (x.status !== "ready") return false;
    if (!part) return true;
    if (x.groupId) return partOf.get(x.groupId) === part;
    return x.key === `p${part}-directions` || (part === 1 && x.key === "p1-begin");
  });
  return joinTimeline(store, e, entries, directions);
}

export function listeningChunks(e) {
  const out = [];
  for (const entry of audioTimeline(e)) {
    const key = entry.groupId ?? "directions";
    const last = out.at(-1);
    if (last && last.key === key) last.entries.push(entry);
    else out.push({ key, entries: [entry] });
  }
  return out;
}

const VOICES = {
  gemini: { f: ["Kore", "Aoede", "Leda", "Zephyr"], m: ["Puck", "Iapetus", "Orus", "Fenrir"] },
  openai: { f: ["marin", "coral", "sage", "shimmer"], m: ["ash", "echo", "ballad", "verse"] },
};
// One narrator for the whole listening section, as in the real test: the same voice as the bundled directions.
const NARRATOR = { gemini: "Charon", openai: "cedar" };

export function voiceFor(provider, e, g, s) {
  const pool = VOICES[provider] ?? VOICES.gemini;
  const narrator =
    provider === "gemini" && e?.directions?.voice
      ? e.directions.voice
      : (NARRATOR[provider] ?? NARRATOR.gemini);
  if (s.speaker === "narrator") return narrator;
  const n = Math.max(0, e.groups.indexOf(g));
  const first = n % 2 ? "m" : "f",
    other = first === "f" ? "m" : "f";
  const usable = (gender) => pool[gender].filter((v) => v !== narrator);
  const pick = (gender, k) => {
    const list = usable(gender);
    return list[(Math.floor(n / 2) + k) % list.length];
  };
  if (/^[FM]2?$/.test(s.speaker ?? "")) return pick(s.speaker[0] === "F" ? "f" : "m", s.speaker.length - 1);
  if (s.speaker === "A") return pick(first, 0);
  if (s.speaker === "B") return pick(other, 0);
  return pick(first, 1); // C
}

export async function buildServer({
  root = dataRoot(),
  photoRoot = BUNDLED_PHOTOS,
  jlptRoot = BUNDLED_JLPT,
  directionsRoot = BUNDLED_DIRECTIONS,
  testMode = TEST_MODE,
  stt,
  secretCodec,
  updater,
  generate = generateWithProvider,
  codex = generateWithCodex,
  live,
  transcriber,
  models = listLiveModels,
  textModels = listTextModels,
  autoUpdate = true,
  autoConnect = autoUpdate,
  smoke = false,
} = {}) {
  const appUpdate = createAppUpdater({ publicKey: UPDATE_PUBLIC_KEY });
  let appUpdating = false;
  const store = await new EpisodeStore(join(root, "episodes")).init();
  const photos = new PhotoLibrary(photoRoot);
  const jlptImages = new PhotoLibrary(jlptRoot);
  /** New episode with its bundled pictures (TOEIC Part 1 photos, JLPT illustrations) and direction clips. */
  async function createEpisode(b) {
    let picks = null;
    const wantsPhotos = (b.exam ?? "toeic") === "toeic" && Number(b.counts?.[1]) > 0;
    if (wantsPhotos && b.fixed !== true) {
      const chosen = await photos.pick(Number(b.counts[1]), await photoUsage());
      picks = await Promise.all(
        chosen.map(async (p) => ({ name: p.name, bytes: await photos.read(p.sha256) })),
      );
    }
    const e = await store.create(b);
    if (e.exam === "jlpt" && e.groups.some((g) => g.pictureItems)) {
      try {
        await store.write(await assignJlptPictures(e));
      } catch (err) {
        await store.remove(e.id);
        throw err;
      }
    }
    if (e.exam === "toeic" && e.groups.some((g) => isAudioGroup(e, g))) {
      const snapshot = await directions.snapshot();
      if (snapshot) {
        e.directions = snapshot;
        await store.write(e);
      }
    }
    return picks ? await attachLibraryPhotos(store, e, picks) : e;
  }
  const jlptUsage = async () => {
    const usage = new Map();
    for (const e of await store.list())
      for (const g of e.groups)
        for (const p of g.pictures ?? []) usage.set(p.sha256, (usage.get(p.sha256) ?? 0) + 1);
    return usage;
  };
  /** Assigns bundled JLPT illustrations to the listening items that need one (grid choices or arrow scenes). */
  const assignJlptPictures = async (e) => {
    const usage = await jlptUsage();
    const chosen = [];
    for (const g of e.groups) {
      if (!g.pictureItems) continue;
      const list = await jlptImages.pick(g.pictureItems, usage, Math.random, chosen, g.pictureKind);
      chosen.push(...list);
      g.pictures = list.map((p, i) => ({ item: i, sha256: p.sha256, kind: p.kind, name: p.name }));
    }
    return e;
  };
  const photoUsage = async () => {
    const usage = new Map();
    for (const e of await store.list())
      for (const g of e.groups) if (g.photoHash) usage.set(g.photoHash, (usage.get(g.photoHash) ?? 0) + 1);
    return usage;
  };
  updater ??= createCodexUpdater({ root: join(root, "codex") });
  let settings = {
    autoUpdate: true,
    liveProvider: "gemini",
    liveModel: "",
    textProvider: "codex",
    textModel: "",
    visionProvider: "codex",
    visionModel: "",
    textEffort: "medium",
    visionEffort: "medium",
    lightModel: "", // Part 2/5 generation and answer checks; empty = same as textModel
    lightEffort: "low",
    sttModel: "",
    sttMode: "auto", // auto: separate transcription, Live transcript if it stays busy · live: Live transcript only
  };
  try {
    settings = { ...settings, ...JSON.parse(await readFile(join(root, "settings.json"), "utf8")) };
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  // Questions and photo items are written by Codex only; Gemini is used only for Live narration.
  if (settings.textProvider !== "codex") Object.assign(settings, { textProvider: "codex", textModel: "" });
  if (settings.visionProvider !== "codex")
    Object.assign(settings, { visionProvider: "codex", visionModel: "" });
  const secretStore = createSecretStore(join(root, "keys.json"), secretCodec);
  const keys = await secretStore.load();
  let keySaveError = false;
  const directions = new DirectionBundle(directionsRoot);
  const audioChecks = !live || !!stt;
  const sttCall = (provider, wav, signal) =>
    (stt ?? transcribeWav)({
      provider,
      apiKey: getKey(provider),
      wav,
      model: settings.sttModel || undefined,
      signal,
      onRetry: (m) => log("info", m),
    });
  // Gemini is used only through Live: a take is checked with the Live session's own transcript plus the
  // length check (which rejects a clip holding a single word). OpenAI takes can still be re-transcribed.
  const narrationChecks = (provider, signal) => {
    if (!audioChecks) return {};
    if (provider === "gemini" || settings.sttMode === "live") return { duration: true };
    return { duration: true, transcribe: (wav) => sttCall(provider, wav, signal) };
  };
  const connections = {};
  let loginTask = null;
  let uiReady = false,
    busy = false,
    updateBusy = false,
    analysisBusy = false,
    lastUpdate = 0,
    updateError = "",
    cooldown = 0;
  const modelCache = new Map();
  const notebookFile = join(root, "notebook.json");
  const studyFile = join(root, "study.json");
  const readStudy = async () => {
    try {
      return cleanStudy(JSON.parse(await readFile(studyFile, "utf8")));
    } catch {
      return cleanStudy({});
    }
  };
  const writeJson = async (file, data) => {
    await writeFile(file + ".tmp", JSON.stringify(data), { mode: 0o600 });
    await rename(file + ".tmp", file);
  };
  let opicBusy = false;
  /** Speech-to-text for a recorded answer: Gemini Live input transcription (Gemini is used only through Live). */
  const transcribe =
    transcriber ??
    (async ({ wav, signal }) => {
      const { provider, apiKey, model } = await liveArgs();
      if (provider !== "gemini")
        throw fail(400, "답변 전사는 Gemini Live로만 합니다. 설정에서 Gemini Live를 연결하세요.");
      return transcribeWithGeminiLive({ model, apiKey, wav, signal });
    });
  let askBusy = false,
    routeBusy = false;
  const routesFile = join(root, "routes.json");
  const readRoutes = async () => {
    try {
      const data = JSON.parse(await readFile(routesFile, "utf8"));
      return data && typeof data === "object" ? data : {};
    } catch {
      return {};
    }
  };
  const finishedResults = async () =>
    (await store.list()).flatMap((e) =>
      e.attempts
        .map((a) => advanceAttempt(a))
        .filter((a) => a.phase === "done")
        .map((a) => ({ e, a })),
    );
  const localDay = (d = new Date()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  /** Routes with stage progress applied (saved when a stage advanced). */
  const currentRoutes = async () => {
    const routes = await readRoutes();
    const results = await finishedResults();
    let changed = false;
    for (const [k, r] of Object.entries(routes)) {
      const next = advanceRoute(r, results);
      if (next !== r) {
        routes[k] = next;
        changed = true;
      }
    }
    if (changed) await writeJson(routesFile, routes);
    return routes;
  };
  const readNotebook = async () => {
    try {
      const data = JSON.parse(await readFile(notebookFile, "utf8"));
      return data && typeof data.mastered === "object" ? data : { mastered: {} };
    } catch {
      return { mastered: {} };
    }
  };
  const token = randomBytes(32).toString("hex");
  const persist = async () => {
    await writeFile(join(root, "settings.tmp"), JSON.stringify(settings), { mode: 0o600 });
    await rename(join(root, "settings.tmp"), join(root, "settings.json"));
  };
  const performUpdate = async () => {
    if (busy || updateBusy || loginTask) return;
    updateBusy = true;
    try {
      if ((await store.list()).some((e) => e.attempts.some((a) => isOpen(a)))) return;
      lastUpdate = Date.now();
      if ((await updater.status()).supported) await updater.install("latest");
      updateError = "";
    } catch {
      updateError = "업데이트 실패 · 기존 엔진을 유지합니다.";
    } finally {
      updateBusy = false;
    }
  };
  // Developer log (shown under Settings in test builds). Keys are masked; unlimited in test mode.
  const logs = [];
  const log = (level, message) => {
    let text = String(message ?? "");
    for (const k of Object.values(keys))
      if (typeof k === "string" && k.length >= 8) text = text.split(k).join("***");
    logs.push({ t: Date.now(), level, text: text.slice(0, 4000) });
    if (!testMode && logs.length > 500) logs.splice(0, logs.length - 500);
  };
  const errText = (err) =>
    [
      err?.status && `HTTP ${err.status}`,
      err?.code,
      err?.message ?? String(err),
      err?.reason && !String(err.message).includes(err.reason) && `원인: ${err.reason}`,
    ]
      .filter(Boolean)
      .join(" · ");
  // Generation cost and time, per episode: Codex calls/tokens and Live takes, shown in the studio.
  const fmtK = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n));
  const addStats = (e, key, add) => {
    e.stats ??= {};
    const s = (e.stats[key] ??= {});
    for (const [k, v] of Object.entries(add)) s[k] = (s[k] ?? 0) + v;
  };
  /** Every Codex call goes through here: model/effort choice, token + time log, per-episode totals. */
  const codexCall = async ({ e, task, prompt, images, light = false, effort, model: forced, signal }) => {
    const model = forced || (light && settings.lightModel) || settings.textModel || undefined;
    const eff = effort ?? (light ? settings.lightEffort || "low" : settings.textEffort || "medium");
    let usage = null;
    const started = Date.now();
    try {
      return await codex({
        executable: (await updater.executable()) ?? "codex",
        prompt,
        images,
        model,
        effort: eff,
        signal,
        onUsage: (u) => (usage = u),
      });
    } finally {
      const ms = Date.now() - started;
      const u = usage ?? { input: 0, cached: 0, output: 0 };
      if (e) addStats(e, "codex", { calls: 1, input: u.input, cached: u.cached, output: u.output, ms });
      log(
        "info",
        `Codex ${task} · ${model ?? "기본 모델"}/${eff} · ${(ms / 1000).toFixed(1)}s · 입력 ${fmtK(u.input)} (캐시 ${fmtK(u.cached)}) · 출력 ${fmtK(u.output)}${usage ? "" : " · 사용량 정보 없음"}`,
      );
    }
  };
  // Gemini narration reuses open Live sessions (one per model and voice) across segments.
  const geminiPool = live ? null : createGeminiLivePool({ onEvent: (m) => log("live", m) });
  let lastVoice = null; // narration is produced voice by voice: stay with this voice while it has lines left
  const speak =
    live ?? ((args) => (args.provider === "gemini" ? geminiPool.speak(args) : auditionWithOpenAILive(args)));
  const getKey = (p) => keys[p] || process.env[p === "gemini" ? "GEMINI_API_KEY" : "OPENAI_API_KEY"];
  async function connectionStates() {
    const installed = await updater.executable();
    return {
      codex: installed ? (connections.codex ?? "unverified") : "unset",
      gemini: getKey("gemini") ? (connections.gemini ?? "unverified") : "unset",
      openai: getKey("openai") ? (connections.openai ?? "unverified") : "unset",
      loginPending: !!loginTask,
    };
  }
  async function checkedModels(provider) {
    if (!["gemini", "openai"].includes(provider)) throw fail(400, "API 공급자를 선택하세요.");
    if (!getKey(provider)) throw fail(400, "설정에서 API 키를 연결하세요.");
    try {
      const apiKey = getKey(provider);
      const list = await models({ provider, apiKey });
      if (getKey(provider) !== apiKey) throw Error("API 키가 변경되었습니다.");
      modelCache.set(provider, list);
      connections[provider] = "connected";
      return list;
    } catch {
      connections[provider] = "error";
      throw fail(502, "API 연결을 확인하지 못했습니다. 키, 권한과 네트워크를 확인하세요.");
    }
  }

  // Connection states are checked on start-up, after a key changes and every 10 minutes, without user action.
  let refreshing = null;
  function refreshConnections() {
    refreshing ??= (async () => {
      const exe = await updater.executable().catch(() => null);
      if (exe && !loginTask) {
        try {
          connections.codex = await codexLoginStatus(exe);
        } catch {
          connections.codex = "error";
        }
      }
      for (const p of ["gemini", "openai"]) if (getKey(p)) await checkedModels(p).catch(() => {});
    })().finally(() => (refreshing = null));
    return refreshing;
  }

  async function liveArgs() {
    const provider = settings.liveProvider,
      apiKey = getKey(provider),
      model = settings.liveModel;
    credentials(provider, apiKey);
    const cached = modelCache.get(provider);
    if (!model || !cached?.some((m) => m.id === model))
      throw fail(400, "설정에서 모델 목록을 갱신하고 Live 모델을 선택하세요.");
    return { provider, apiKey, model };
  }
  const send = (res, data, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  async function stream(req, res, file, type) {
    const { size } = await stat(file);
    let start = 0,
      end = size - 1;
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m || (!m[1] && !m[2])) throw fail(416, "범위 오류");
      start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
      end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
      if (!Number.isSafeInteger(start) || start < 0 || start >= size || end < start)
        throw fail(416, "범위 오류");
      res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    res.writeHead(range ? 206 : 200, {
      "Content-Type": type,
      "Content-Length": end - start + 1,
      "Accept-Ranges": "bytes",
    });
    if (req.method === "HEAD") res.end();
    else
      createReadStream(file, { start, end })
        .on("error", () => res.destroy())
        .pipe(res);
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    try {
      const port = server.address()?.port;
      if (
        req.headers.host !== `127.0.0.1:${port}` ||
        (req.headers.origin && req.headers.origin !== `http://127.0.0.1:${port}`) ||
        req.headers["sec-fetch-site"] === "cross-site"
      )
        throw fail(403, "다른 사이트의 요청은 허용하지 않습니다.");
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      if (req.method === "GET" && path === "/api/session") {
        send(res, { token, build: VERSION, testMode, ...(smoke ? { smoke: true } : {}) });
        return;
      }
      if (testMode && req.method === "GET" && path === "/api/logs") {
        const since = Math.max(
          0,
          Number(new URL(req.url, "http://localhost").searchParams.get("since")) || 0,
        );
        send(res, { from: since, count: logs.length, lines: logs.slice(since, since + 5000) });
        return;
      }
      if (smoke && req.method === "GET" && path === "/api/smoke") {
        send(res, { uiReady });
        return;
      }
      const direction = /^\/api\/directions\/([a-z0-9-]+)\.wav$/.exec(path);
      if (direction && ["GET", "HEAD"].includes(req.method)) {
        const wav = await directions.read(direction[1]);
        res.writeHead(200, {
          "Content-Type": "audio/wav",
          "Content-Length": wav.length,
          "Cache-Control": "private, max-age=86400",
        });
        res.end(req.method === "HEAD" ? undefined : wav);
        return;
      }
      const exported = /^\/api\/export\/([a-zA-Z0-9-]+)\/(listening|part-[1-4])\.wav$/.exec(path);
      if (exported && ["GET", "HEAD"].includes(req.method)) {
        const e = await store.read(exported[1]);
        const part = exported[2] === "listening" ? null : Number(exported[2].slice(5));
        const wav = await exportWav(store, e, directions, part);
        const name = `${e.title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "mark-and-listen"} - ${part ? `Part ${part}` : "LC"}.wav`;
        res.writeHead(200, {
          "Content-Type": "audio/wav",
          "Content-Length": wav.length,
          "Content-Disposition": `attachment; filename="export.wav"; filename*=UTF-8''${encodeURIComponent(name)}`,
        });
        res.end(req.method === "HEAD" ? undefined : wav);
        return;
      }
      const listening = /^\/api\/listening\/([a-zA-Z0-9-]+)\.wav$/.exec(path);
      if (listening && testMode && ["GET", "HEAD"].includes(req.method)) {
        const wav = await listeningWav(store, await store.read(listening[1]), directions);
        res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length });
        res.end(req.method === "HEAD" ? undefined : wav);
        return;
      }
      if (req.method === "GET" && path === "/api/notebook") {
        const { mastered, reviews = {} } = await readNotebook();
        // Review schedule per note; a new wrong answer after the last review starts the schedule again.
        const entries = notebookEntries(await store.list(), mastered).map((n) => {
          const r = reviews[n.key];
          if (!r || (r.last ?? 0) < n.at) return { ...n, stage: 0, due: null };
          return { ...n, stage: r.stage, due: r.due, last: r.last, mastered: n.mastered || r.mastered };
        });
        send(res, { entries });
        return;
      }
      if (req.method === "GET" && path === "/api/routes") {
        send(res, await currentRoutes());
        return;
      }
      if (req.method === "GET" && path === "/api/study") {
        send(res, await readStudy());
        return;
      }
      if (req.method === "GET" && path === "/api/library") {
        send(res, { episodes: await store.list() });
        return;
      }
      if (req.method === "GET" && path === "/api/app-update") {
        send(res, {
          enabled:
            appUpdate.enabled && process.platform === "win32" && process.env.MARK_LISTEN_PARENT_PIPE === "1",
          version: VERSION,
        });
        return;
      }
      if (req.method === "GET" && path === "/api/connections") {
        send(res, await connectionStates());
        return;
      }
      if (req.method === "GET" && path === "/api/settings") {
        send(res, {
          ...settings,
          keys: { gemini: !!getKey("gemini"), openai: !!getKey("openai") },
          codex: await updater.status(),
          updateBusy,
          updateError,
          dataRoot: root,
          keySaveError,
        });
        return;
      }
      const photo = /^\/api\/photo\/([0-9a-f-]{36})\/(p1-[1-6])$/.exec(path);
      if (photo && ["GET", "HEAD"].includes(req.method)) {
        await stream(req, res, photoPath(store.root, photo[1], photo[2]), "image/jpeg");
        return;
      }
      const jimg = /^\/api\/jlpt-image\/([0-9a-f-]{36})\/([a-z0-9-]{1,40})$/.exec(path);
      if (jimg && ["GET", "HEAD"].includes(req.method)) {
        // Shown only inside an episode (exam, review, print), never as a browsable library.
        const e = await store.read(jimg[1]);
        const q = e.groups.flatMap((g) => g.questions ?? []).find((x) => x.id === jimg[2]);
        if (!q?.image?.sha256) throw fail(404, "그림 없음");
        const bytes = await jlptImages.read(q.image.sha256);
        res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" });
        res.end(req.method === "HEAD" ? undefined : bytes);
        return;
      }
      const media = /^\/api\/media\/([a-zA-Z0-9-]+)\/([a-zA-Z0-9-]+)$/.exec(path);
      if (media && ["GET", "HEAD"].includes(req.method)) {
        await stream(req, res, await store.audio(media[1], media[2]), "audio/wav");
        return;
      }
      if (req.method === "POST" && path === "/api/opic/answer") {
        // A recorded OPIc answer: 16-bit mono WAV made in the browser, saved next to the episode's audio.
        if (req.headers["x-mark-session"] !== token) throw fail(403, "앱을 새로고침하세요.");
        const id = url.searchParams.get("id") ?? "",
          qid = url.searchParams.get("q") ?? "";
        let size = 0;
        const parts = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 12_000_000) throw fail(413, "녹음이 너무 깁니다 (최대 약 6분).");
          parts.push(chunk);
        }
        const wav = Buffer.concat(parts);
        let rate;
        try {
          rate = validateWav(wav);
        } catch {
          throw fail(400, "녹음 형식을 읽지 못했습니다.");
        }
        const e = await store.read(id);
        if (e.exam !== "opic") throw fail(400, "OPIc 회차가 아닙니다.");
        if (!e.speaking?.startedAt || e.speaking.submittedAt) throw fail(409, "진행 중인 응시가 없습니다.");
        if (!questionsOf(e).some((q) => q.id === qid) || !/^[a-z0-9-]{1,40}$/.test(qid))
          throw fail(404, "문항 없음");
        // One answer per question and try, as in the real test; every try keeps its own files.
        if (e.speaking.answers[qid]) throw fail(409, "이미 답한 문항입니다.");
        const sid = `ans-t${e.speaking.try ?? 1}-${qid}`;
        const dest = await store.audio(e.id, sid);
        await mkdir(dirname(dest), { recursive: true });
        // "wx": never replace a saved recording.
        await writeFile(dest, wav, { flag: "wx" }).catch((err) => {
          throw err.code === "EEXIST" ? fail(409, "이미 저장된 답변입니다.") : err;
        });
        const fresh = await store.read(id);
        fresh.speaking.answers[qid] = {
          file: sid,
          duration: (wav.length - 44) / (rate * 2),
          at: Date.now(),
          audio: `/api/media/${e.id}/${sid}`,
          transcript: null,
        };
        await store.write(fresh);
        send(res, { answer: fresh.speaking.answers[qid] });
        return;
      }
      if (req.method === "POST" && path.startsWith("/api/")) {
        if (req.headers["x-mark-session"] !== token) throw fail(403, "앱을 새로고침하세요.");
        const b = await json(req);
        if (smoke && path === "/api/smoke") {
          uiReady = b.uiReady === true;
          send(res, { uiReady });
          return;
        }
        if (path === "/api/settings") {
          if (busy || updateBusy) throw fail(409, "현재 작업이 끝난 후 설정을 바꾸세요.");
          if (b.keyProvider) {
            if (b.apiKey === "" && ["gemini", "openai"].includes(b.keyProvider)) delete keys[b.keyProvider];
            else {
              credentials(b.keyProvider, b.apiKey);
              keys[b.keyProvider] = b.apiKey;
            }
            try {
              await secretStore.save(keys);
            } catch {
              // The key still works for this session; it just could not be written to disk.
              keySaveError = true;
            }
            if (autoConnect) void refreshConnections();
            connections[b.keyProvider] = "unverified";
            modelCache.delete(b.keyProvider);
          }
          for (const k of ["liveProvider", "textProvider", "visionProvider"])
            if (b[k] !== undefined) {
              const allowed = k === "liveProvider" ? ["gemini", "openai"] : ["codex"];
              if (!allowed.includes(b[k])) throw fail(400, "공급자 오류");
              settings[k] = b[k];
            }
          for (const k of ["liveModel", "textModel", "visionModel", "lightModel", "sttModel"])
            if (b[k] !== undefined) {
              if (typeof b[k] !== "string" || b[k].length > 160 || !/^[a-zA-Z0-9_.:-]*$/.test(b[k]))
                throw fail(400, "모델 ID 오류");
              settings[k] = b[k];
            }
          for (const k of ["textEffort", "visionEffort", "lightEffort"])
            if (b[k] !== undefined) {
              if (!["low", "medium", "high", "xhigh"].includes(b[k])) throw fail(400, "추론 정도 오류");
              settings[k] = b[k];
            }
          if (b.sttMode !== undefined) {
            if (!["auto", "live"].includes(b.sttMode)) throw fail(400, "전사 검증 방식 오류");
            settings.sttMode = b.sttMode;
          }
          if (typeof b.autoUpdate === "boolean") settings.autoUpdate = b.autoUpdate;
          await persist();
          send(res, { ok: true });
          return;
        }

        if (path === "/api/app-update/check") {
          if (appUpdating) throw fail(409, "앱 업데이트가 진행 중입니다.");
          try {
            send(res, { update: await appUpdate.check() });
          } catch (e) {
            throw fail(502, e.message);
          }
          return;
        }
        if (path === "/api/app-update/install") {
          if (busy || updateBusy || loginTask || appUpdating)
            throw fail(409, "진행 중인 작업을 마친 뒤 설치하세요.");
          if (process.platform !== "win32" || process.env.MARK_LISTEN_PARENT_PIPE !== "1")
            throw fail(400, "Windows 데스크톱 앱에서 설치하세요.");
          appUpdating = true;
          busy = true;
          try {
            if ((await store.list()).some((e) => e.attempts.some((a) => isOpen(a))))
              throw fail(409, "진행 중인 시험을 마친 뒤 설치하세요.");
            await appUpdate.install(b.version);
            res.once("finish", () => setTimeout(() => console.log("MARK_INSTALL_READY"), 300));
            send(res, { installing: true });
          } catch (e) {
            appUpdating = false;
            busy = false;
            throw fail(e.status || 502, e.message);
          }
          return;
        }
        if (path === "/api/codex-models") {
          send(res, await codexModels());
          return;
        }
        if (path === "/api/text-models") {
          if (!["gemini", "openai"].includes(b.provider)) throw fail(400, "API 공급자를 선택하세요.");
          if (!getKey(b.provider)) throw fail(400, "먼저 API 키를 연결하세요.");
          try {
            send(res, { models: await textModels({ provider: b.provider, apiKey: getKey(b.provider) }) });
          } catch (err) {
            throw fail(502, err.message);
          }
          return;
        }
        if (path === "/api/models") {
          send(res, { models: await checkedModels(b.provider) });
          return;
        }
        if (path === "/api/connection/check") {
          if (b.provider === "codex") {
            const exe = await updater.executable();
            if (exe && !loginTask) {
              try {
                connections.codex = await codexLoginStatus(exe);
              } catch {
                connections.codex = "error";
              }
            }
          } else await checkedModels(b.provider);
          send(res, await connectionStates());
          return;
        }
        if (path === "/api/codex/update") {
          if (busy || updateBusy || loginTask) throw fail(409, "작업 중에는 교체하지 않습니다.");
          await performUpdate();
          send(res, { status: await updater.status(), error: updateError });
          return;
        }
        if (path === "/api/codex/browser-login") {
          if (busy || updateBusy || loginTask) throw fail(409, "진행 중인 작업이 있습니다.");
          const exe = await updater.executable();
          if (!exe) throw fail(400, "Codex 엔진을 먼저 설치하세요.");
          connections.codex = "unverified";
          const controller = new AbortController();
          const abortLogin = () => controller.abort();
          server.once("close", abortLogin);
          loginTask = codexBrowserLogin(
            exe,
            AbortSignal.any([controller.signal, AbortSignal.timeout(300000)]),
          )
            .then(
              (status) => {
                connections.codex = status;
              },
              () => {
                connections.codex = "error";
              },
            )
            .finally(() => {
              server.removeListener("close", abortLogin);
              loginTask = null;
            });
          send(res, await connectionStates());
          return;
        }
        if (path === "/api/photo-pilot") {
          if (!testMode) throw fail(404, "API 없음");
          const { provider, model } = b;
          if (
            !["gemini", "openai"].includes(provider) ||
            typeof model !== "string" ||
            !/^[a-z0-9][a-z0-9_.-]{0,100}$/i.test(model)
          )
            throw fail(400, "이미지 입력을 지원하는 공급자와 모델 ID를 지정하세요.");
          if (!getKey(provider)) throw fail(400, "설정에서 선택한 이미지 공급자의 API 키를 연결하세요.");
          let photos;
          try {
            photos = decodePack(b.images);
          } catch (e) {
            throw fail(400, e.message);
          }
          const episode = await store.create({ counts: { 1: 6 }, title: "Part 1 · 사진 6장 파일럿" });
          episode.photoPilot = { provider, model };
          send(res, await attachPhotos(store, episode, photos));
          return;
        }
        if (path === "/api/listening-check") {
          if (!testMode) throw fail(404, "API 없음");
          if (busy) throw fail(409, "제작 작업이 끝난 뒤 검사하세요.");
          const e = await store.read(b.id);
          const chunks = listeningChunks(e).filter((c) => c.entries.every((x) => x.status === "ready"));
          const index = Number(b.index) || 0;
          if (index >= chunks.length) {
            send(res, { total: chunks.length, done: true, check: e.listeningCheck ?? null });
            return;
          }
          busy = true;
          try {
            const c = chunks[index];
            const wav = await joinTimeline(store, e, c.entries, directions);
            // No transcription service: Gemini is used only through Live. The joined audio is checked against
            // what each saved segment is (file integrity, length that fits the script, the take's own transcript)
            // and against the exam timeline (order and pauses).
            const problems = [];
            let prevEnd = null;
            for (const x of c.entries) {
              if (prevEnd !== null && x.start < prevEnd - 1e-6) problems.push(`순서 오류: ${x.id ?? x.key}`);
              prevEnd = x.end;
              if (x.kind === "direction") continue;
              const seg = e.groups.flatMap((g) => g.segments ?? []).find((y) => y.id === x.id);
              try {
                const bytes = await readFile(await store.audio(e.id, x.id));
                if (createHash("sha256").update(bytes).digest("hex") !== seg?.sha256)
                  problems.push(`파일 손상: ${x.id}`);
              } catch {
                problems.push(`음원 없음: ${x.id}`);
              }
              const fit = plausibleDuration(x.text, x.duration ?? 0);
              if (!fit.ok) problems.push(`${x.id}: ${fit.reason}`);
            }
            const said = c.entries
              .map((x) => (x.kind === "direction" ? x.text : (x.transcript ?? "")))
              .join("\n");
            const diff = transcriptDiff(c.entries.map((x) => x.text).join("\n"), said);
            const g = e.groups.find((x) => x.id === c.key);
            const result = {
              key: c.key,
              label: g ? `${g.id} · Part ${g.part}` : "안내 방송",
              seconds: Math.round(((wav.length - 44) / 2 / wav.readUInt32LE(24)) * 10) / 10,
              exact: diff.exact && !problems.length,
              missing: diff.missing,
              added: diff.added,
              ops: diff.ops,
              problems,
              transcript: said.slice(0, 6000),
            };
            if (index === 0 || !e.listeningCheck) e.listeningCheck = { at: Date.now(), results: [] };
            e.listeningCheck.results = e.listeningCheck.results.filter((r) => r.key !== c.key).concat(result);
            await store.write(e);
            send(res, { total: chunks.length, index, result });
          } catch (err) {
            throw fail(err.status === 429 ? 429 : 502, err.message || "합친 음원 검사 실패");
          } finally {
            busy = false;
          }
          return;
        }
        if (path === "/api/episodes/swap-photo") {
          if (!testMode) throw fail(404, "API 없음");
          if (busy) throw fail(409, "제작 작업이 끝난 뒤 교체하세요.");
          const e = await store.read(b.id);
          if (e.attempts.length) throw fail(409, "응시한 회차는 변경할 수 없습니다.");
          const g = e.groups.find((x) => x.id === b.groupId && x.photoHash);
          if (!g || !e.photoPart1) throw fail(400, "보관함 사진을 쓰는 Part 1 문항이 아닙니다.");
          const library = await photos.list();
          const avoid = e.groups
            .filter((x) => x.photoHash)
            .map(
              (x) =>
                library.find((p) => p.sha256 === x.photoHash) ?? {
                  sha256: x.photoHash,
                  name: x.photoName ?? "",
                },
            );
          let next;
          try {
            [next] = await photos.pick(1, await photoUsage(), Math.random, avoid);
          } catch (err) {
            throw fail(400, err.message);
          }
          const bytes = await photos.read(next.sha256);
          await writeFile(photoPath(store.root, e.id, g.id), bytes, { mode: 0o600 });
          Object.assign(g, {
            photoHash: next.sha256,
            photoName: next.name,
            status: "pending",
            reviewed: false,
            questions: [],
            segments: [],
            error: null,
          });
          send(res, await store.write(e));
          return;
        }
        if (path === "/api/episodes") {
          try {
            send(res, await createEpisode(b));
          } catch (e) {
            throw fail(400, e.message);
          }
          return;
        }
        if (path === "/api/route") {
          // Codex (light model) designs the learning route toward the goal; validated before it is saved.
          if (routeBusy) throw fail(409, "학습 루트를 만드는 중입니다.");
          const exam = b.exam;
          if (exam !== "toeic" && exam !== "jlpt")
            throw fail(400, "학습 루트는 TOEIC·JLPT에서 만들 수 있습니다.");
          const study = await readStudy();
          const goal = study.goals[exam] ?? {};
          const results = await finishedResults();
          const level =
            exam === "jlpt"
              ? (goal.level ??
                goal.current?.level ??
                results
                  .filter((r) => r.e.exam === "jlpt")
                  .sort((x, y) => y.a.submittedAt - x.a.submittedAt)[0]?.e.config?.level ??
                "N3")
              : null;
          const routes = await readRoutes();
          // A route starts from a measured level: a diagnostic or any attempt, or a score the learner entered.
          if (
            !results.some((r) => r.e.exam === exam && (exam !== "jlpt" || r.e.config?.level === level)) &&
            !goal.current
          )
            throw fail(409, "먼저 진단 테스트를 보거나 현재 점수를 입력하세요.");
          routeBusy = true;
          try {
            log("info", `학습 루트 설계 ${exam}${level ? " " + level : ""}`);
            const raw = await codexCall({
              task: "학습 루트",
              prompt: routePrompt({
                exam,
                level,
                goal,
                daysLeft: daysUntil(goal.date),
                minutes: goal.minutes ?? 15,
                stats: skillStats(results, exam, level),
                previous: routes[exam]?.level === level ? routes[exam] : null,
              }),
              light: true,
              signal: AbortSignal.timeout(240000),
            });
            const route = {
              ...validateRoute(parseRouteJson(raw), exam, level),
              model: settings.lightModel || settings.textModel || "codex",
            };
            routes[exam] = route;
            await writeJson(routesFile, routes);
            log("ok", `학습 루트 ${route.stages.length}단계 저장`);
            send(res, route);
          } catch (err) {
            log("error", `학습 루트 실패: ${errText(err)}`);
            throw fail(err.status || 502, err.message || "학습 루트를 만들지 못했습니다.");
          } finally {
            routeBusy = false;
          }
          return;
        }
        if (path === "/api/daily") {
          // Today's short set from the route's current stage: made once a day, reused when asked again.
          const exam = b.exam;
          const routes = await currentRoutes();
          const route = routes[exam];
          if (!route) throw fail(409, "먼저 학습 루트를 만드세요.");
          const today = isDay(b.day) ? b.day : localDay();
          const existing = (await store.list()).find((e) => e.exam === exam && e.config?.daily === today);
          if (existing) {
            send(res, { episode: existing, created: false });
            return;
          }
          const study = await readStudy();
          const results = await finishedResults();
          const body = dailyPlan(route, {
            minutes: study.goals[exam]?.minutes ?? 15,
            traps: trapsFrom(skillStats(results, exam, route.level)),
          });
          body.config.daily = today;
          try {
            send(res, { episode: await createEpisode(body), created: true });
          } catch (e) {
            throw fail(400, e.message);
          }
          return;
        }
        if (path === "/api/episodes/rename") {
          send(res, await store.rename(b.id, b.title));
          return;
        }
        if (path === "/api/episodes/delete") {
          if (busy) throw fail(409, "제작 작업이 끝난 뒤 삭제하세요.");
          const e = await store.read(b.id);
          if (e.attempts.some((a) => isOpen(a)))
            throw fail(409, "진행 중인 응시가 있는 회차는 삭제할 수 없습니다.");
          await store.remove(b.id);
          const notebook = await readNotebook();
          for (const key of Object.keys(notebook.mastered))
            if (key.startsWith(b.id + ":")) delete notebook.mastered[key];
          await writeFile(notebookFile, JSON.stringify(notebook), { mode: 0o600 });
          send(res, { ok: true });
          return;
        }
        if (path === "/api/attempt/delete") {
          try {
            send(res, await store.removeAttempt(b.id, b.attemptId));
          } catch (e) {
            throw fail(409, e.message);
          }
          return;
        }
        if (path === "/api/notebook") {
          if (typeof b.key !== "string" || !/^[a-zA-Z0-9-]{1,90}:[a-zA-Z0-9-]{1,90}$/.test(b.key))
            throw fail(400, "오답 노트 항목 오류");
          const notebook = await readNotebook();
          notebook.reviews ??= {};
          if (b.result === "correct" || b.result === "wrong") {
            // A retry in the notebook moves the note along the 1·3·7·14-day schedule.
            const next = nextReview(notebook.reviews[b.key], b.result === "correct");
            notebook.reviews[b.key] = next;
            if (next.mastered) notebook.mastered[b.key] = Date.now();
            await writeFile(notebookFile + ".tmp", JSON.stringify(notebook), { mode: 0o600 });
            await rename(notebookFile + ".tmp", notebookFile);
            send(res, { ok: true, review: next });
            return;
          }
          if (b.mastered === true) notebook.mastered[b.key] = Date.now();
          else {
            delete notebook.mastered[b.key];
            delete notebook.reviews[b.key];
          }
          await writeFile(notebookFile + ".tmp", JSON.stringify(notebook), { mode: 0o600 });
          await rename(notebookFile + ".tmp", notebookFile);
          send(res, { ok: true });
          return;
        }
        if (path === "/api/attempt/start") {
          if (busy) throw fail(409, "제작 작업 종료 후 응시하세요.");
          busy = true;
          try {
            // Episodes made before part directions were bundled get them before their first attempt.
            const pre = await store.read(b.id);
            if (
              !pre.directions &&
              !pre.attempts.length &&
              pre.exam === "toeic" &&
              pre.groups.some((g) => isAudioGroup(pre, g))
            ) {
              const snapshot = await directions.snapshot();
              if (snapshot) {
                pre.directions = snapshot;
                await store.write(pre);
              }
            }
            send(res, await store.begin(b.id));
          } catch (e) {
            throw fail(409, e.code === "ENOENT" ? "저장된 음원이 없습니다." : e.message);
          } finally {
            busy = false;
          }
          return;
        }
        if (path === "/api/opic/start") {
          const e = await store.read(b.id);
          if (e.exam !== "opic") throw fail(400, "OPIc 회차가 아닙니다.");
          if (!readyToTake(e)) throw fail(409, "질문 생성과 낭독이 끝나야 응시할 수 있습니다.");
          if (e.speaking?.startedAt && !e.speaking.submittedAt) {
            send(res, e);
            return;
          }
          // A new try keeps the earlier result in the history.
          if (e.speaking?.submittedAt) (e.speakingHistory ??= []).push(e.speaking);
          e.speaking = { startedAt: Date.now(), answers: {}, try: (e.speakingHistory?.length ?? 0) + 1 };
          send(res, await store.write(e));
          return;
        }
        if (path === "/api/opic/submit") {
          const e = await store.read(b.id);
          if (!e.speaking?.startedAt) throw fail(409, "진행 중인 응시가 없습니다.");
          e.speaking.submittedAt ??= Date.now();
          send(res, await store.write(e));
          return;
        }
        if (path === "/api/opic/evaluate") {
          // Transcribe every answer (Live), then Codex estimates the grade with feedback per question.
          if (opicBusy) throw fail(409, "평가 중입니다.");
          const e = await store.read(b.id);
          if (!e.speaking?.submittedAt) throw fail(409, "응시를 마친 뒤 평가할 수 있습니다.");
          opicBusy = true;
          try {
            const answers = e.speaking.answers;
            for (const [qid, a] of Object.entries(answers)) {
              if (typeof a.transcript === "string") continue;
              const wav = await readFile(await store.audio(e.id, a.file ?? "ans-" + qid));
              if (isSilent(wav)) a.transcript = "";
              else
                try {
                  log("info", `답변 전사 ${qid} (${Math.round(a.duration)}초)`);
                  a.transcript = (await transcribe({ wav, signal: AbortSignal.timeout(150000) })).transcript;
                  a.sttError = null;
                } catch (err) {
                  a.sttError = errText(err);
                  log("error", `답변 전사 실패 ${qid}: ${a.sttError}`);
                }
              const fresh = await store.read(e.id);
              fresh.speaking.answers[qid] = a;
              await store.write(fresh);
            }
            const failed = Object.values(answers).filter((a) => typeof a.transcript !== "string").length;
            if (failed)
              throw fail(
                502,
                `답변 ${failed}개를 전사하지 못했습니다. Gemini Live 연결을 확인하고 다시 평가하세요.`,
              );
            const evaluation = parseEvaluation(
              await codexCall({
                e,
                task: "OPIc 평가",
                prompt: evaluationPrompt(e, answers),
                signal: AbortSignal.timeout(300000),
              }),
              e,
            );
            const fresh = await store.read(e.id);
            fresh.speaking.evaluation = { ...evaluation, at: Date.now() };
            send(res, await store.write(fresh));
          } catch (err) {
            log("error", `OPIc 평가 실패: ${errText(err)}`);
            throw err.status ? err : fail(502, err.message || "평가하지 못했습니다.");
          } finally {
            opicBusy = false;
          }
          return;
        }
        if (path === "/api/study") {
          const next = cleanStudy({ ...(await readStudy()), ...b });
          await writeJson(studyFile, next);
          send(res, next);
          return;
        }
        if (path === "/api/ask") {
          // A learner's question about one item, answered by Codex after the attempt; kept with the episode.
          if (askBusy) throw fail(409, "이전 질문에 답하는 중입니다.");
          const text = String(b.text ?? "").trim();
          if (!text || text.length > 600) throw fail(400, "질문을 600자 이내로 입력하세요.");
          const e = await store.read(b.id);
          const q = questionsOf(e).find((x) => x.id === b.questionId);
          if (!q) throw fail(404, "문항을 찾을 수 없습니다.");
          if (!e.attempts.some((a) => advanceAttempt(a).phase === "done"))
            throw fail(409, "응시를 마친 문항만 질문할 수 있습니다.");
          askBusy = true;
          try {
            const g = e.groups.find((x) => x.questions?.some((y) => y.id === q.id));
            const answer = parseAsk(
              await codexCall({
                task: "문항 질문",
                prompt: askPrompt(e, g, q, text, e.asks?.[q.id] ?? []),
                light: true,
                signal: AbortSignal.timeout(180000),
              }),
            );
            const fresh = await store.read(e.id);
            fresh.asks ??= {};
            (fresh.asks[q.id] ??= []).push({ q: text, a: answer, at: Date.now() });
            fresh.asks[q.id] = fresh.asks[q.id].slice(-10);
            await store.write(fresh);
            send(res, { answer, asks: fresh.asks[q.id] });
          } catch (err) {
            log("error", `문항 질문 실패: ${errText(err)}`);
            throw fail(err.status || 502, err.message || "답을 받지 못했습니다.");
          } finally {
            askBusy = false;
          }
          return;
        }
        if (path === "/api/attempt/analysis") {
          // Codex writes the weakness report for a finished attempt (once; again only when asked).
          if (analysisBusy) throw fail(409, "다른 분석이 진행 중입니다.");
          const e = await store.read(b.id);
          const a = e.attempts.find((x) => x.id === b.attemptId);
          if (!a || advanceAttempt(a).phase !== "done")
            throw fail(409, "채점이 끝난 응시만 분석할 수 있습니다.");
          if (a.analysis && b.refresh !== true) {
            send(res, a.analysis);
            return;
          }
          analysisBusy = true;
          try {
            log("info", `응시 분석 시작 ${e.id.slice(0, 8)} · ${settings.textModel || "Codex 기본 모델"}`);
            const raw = await codexCall({
              task: "응시 분석",
              prompt: analysisPrompt(e, advanceAttempt(a)),
              signal: AbortSignal.timeout(300000),
            });
            const analysis = { ...parseAnalysis(raw), at: Date.now(), model: settings.textModel || "codex" };
            await store.saveAnalysis(e.id, a.id, analysis);
            log("ok", "응시 분석 완료");
            send(res, analysis);
          } catch (err) {
            log("error", `응시 분석 실패: ${errText(err)}`);
            throw fail(err.status || 502, err.message || "분석에 실패했습니다.");
          } finally {
            analysisBusy = false;
          }
          return;
        }
        if (path === "/api/attempt/action") {
          send(res, await store.attempt(b.id, b.attemptId, b.action));
          return;
        }
        if (["/api/produce", "/api/test-live"].includes(path)) {
          if (busy || updateBusy) throw fail(409, "다른 제작 또는 업데이트가 진행 중입니다.");
          if (Date.now() < cooldown) throw fail(429, "사용량 한도 이후 잠시 기다려 주세요.");
          busy = true;
          const abort = new AbortController();
          const close = () => abort.abort();
          res.once("close", close);
          try {
            // A batch is up to four Codex calls (make, check, rewrite, re-check).
            const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(900000)]);
            if (path === "/api/test-live") {
              const args = await liveArgs();
              const r = await verifiedNarration(
                speak,
                {
                  ...args,
                  prompt:
                    b.script === "choices"
                      ? "A. The woman is arranging books.\nB. The window is closed.\nC. Three chairs are by the door.\nD. The table is not empty."
                      : b.script === "single"
                        ? "The meeting starts at ten fifteen."
                        : "The meeting starts at ten fifteen. Please bring three copies.",
                  voice: args.provider === "gemini" ? "Kore" : "marin",
                  signal,
                },
                narrationChecks(args.provider, signal),
              ).catch((e) => {
                if (e.code === "NARRATION_MISMATCH")
                  throw Object.assign(fail(422, e.message), { detail: e.last });
                throw e;
              });
              send(res, { wav: r.wav.toString("base64"), transcript: r.transcript });
              return;
            }
            const e = await store.read(b.id);
            if (e.attempts.length) throw fail(409, "응시한 회차는 변경할 수 없습니다. 새 회차를 만드세요.");
            const MAX_TRIES = 3;
            if (b.retryFailed === true) {
              for (const x of e.groups)
                if (x.status === "failed") Object.assign(x, { status: "pending", tries: 0, error: null });
              for (const x of e.groups)
                for (const seg of x.segments ?? [])
                  if (seg.status === "failed") Object.assign(seg, { status: "pending", error: null });
              await store.write(e);
            }
            const textCall = (prompt, task, light = false) => codexCall({ e, task, prompt, light, signal });
            let g = e.groups.find((x) => x.status !== "ready" && x.status !== "failed");
            if (g && e.exam === "toeic" && !g.photoHash && !(e.fixed || b.fixed === true)) {
              // Several sets of one part per Codex call, one solver call for all of them, and a rewrite of only
              // the questions whose key did not hold up.
              const batch = pickBatch(e, g);
              for (const x of batch) x.tries = (x.tries ?? 0) + 1;
              const label = `Part ${g.part} ${batch.length}세트`;
              const light = g.part === 2 || g.part === 5;
              const settle = (x, reason) => {
                log("error", `문항 ${x.id} 실패: ${reason}`);
                x.lastError = String(reason).slice(0, 300);
                if (x.tries < MAX_TRIES) x.status = "pending";
                else {
                  x.status = "failed";
                  x.error = "문항을 만들지 못했습니다. 잠시 뒤 ‘실패 항목 다시 시도’를 눌러 주세요.";
                }
              };
              const started = Date.now();
              try {
                log("info", `문항 생성 ${label}: ${batch.map((x) => x.id).join(", ")}`);
                const made = parseBatch(
                  await codexCall({
                    e,
                    task: `생성 · ${label}`,
                    prompt: batchPrompt(batch, e),
                    light,
                    signal,
                  }),
                  batch,
                  e,
                );
                for (const m of made) if (m.error) settle(m.g, m.error);
                const good = made.filter((m) => m.parsed);
                const pass = [];
                if (good.length) {
                  const checks = checkBatch(
                    await codexCall({
                      e,
                      task: `정답 확인 · ${good.length}세트`,
                      prompt: solveBatchPrompt(
                        e,
                        good.map((m) => m.parsed),
                      ),
                      light: true,
                      signal,
                    }),
                    good.map((m) => m.parsed),
                  );
                  const fix = [];
                  good.forEach((m, i) => {
                    if (checks[i].ok) pass.push(m);
                    else if (checks[i].wrong?.length) fix.push({ ...m, wrong: checks[i].wrong });
                    else settle(m.g, checks[i].reason);
                  });
                  if (fix.length) {
                    log(
                      "info",
                      `정답이 갈린 문항만 다시 쓰기: ${fix.map((f) => `${f.g.id}#${f.wrong.map((k) => k + 1).join(",")}`).join(" ")}`,
                    );
                    const repaired = applyRepair(
                      await codexCall({
                        e,
                        task: `문항 수정 · ${fix.length}세트`,
                        prompt: repairPrompt(
                          e,
                          fix.map((f) => ({ g: f.parsed, wrong: f.wrong })),
                        ),
                        signal,
                      }),
                      fix.map((f) => ({ g: f.g, data: f.data, wrong: f.wrong })),
                      e,
                    );
                    for (const r of repaired) if (r.error) settle(r.g, r.error);
                    const ok2 = repaired.filter((r) => r.parsed);
                    if (ok2.length) {
                      const again = checkBatch(
                        await codexCall({
                          e,
                          task: `정답 재확인 · ${ok2.length}세트`,
                          prompt: solveBatchPrompt(
                            e,
                            ok2.map((r) => r.parsed),
                          ),
                          light: true,
                          signal,
                        }),
                        ok2.map((r) => r.parsed),
                      );
                      ok2.forEach((r, i) => (again[i].ok ? pass.push(r) : settle(r.g, again[i].reason)));
                    }
                  }
                }
                for (const m of pass) {
                  Object.assign(m.g, m.parsed, { verified: true, error: null });
                  delete m.g.lastError;
                  log("ok", `문항 ${m.g.id} 검증 통과`);
                }
                addStats(e, "questions", { ms: Date.now() - started, sets: pass.length });
              } catch (err) {
                log("error", `문항 생성 ${label} 실패: ${errText(err)}`);
                if (err.status === 400 || err.status === 429) {
                  for (const x of batch) {
                    x.tries -= 1;
                    x.error = err.message;
                  }
                  await store.write(e);
                  throw err;
                }
                for (const x of batch) if (x.status !== "ready") settle(x, err.message ?? String(err));
              }
              await store.write(e);
              send(res, { episode: e, more: true });
              return;
            }
            if (g) {
              g.tries = (g.tries ?? 0) + 1;
              try {
                if (g.photoHash) {
                  // Photo questions never fall back to the bundled illustrations.
                  const vision = e.photoPilot ?? {
                    provider: settings.visionProvider,
                    model: settings.visionModel,
                  };
                  if (vision.provider !== "codex" && !getKey(vision.provider))
                    throw fail(400, "설정에서 사진 문항 엔진(이미지 입력)의 API 키를 연결하세요.");
                  Object.assign(
                    g,
                    await createPhotoQuestion({
                      store,
                      episode: e,
                      group: g,
                      modelCall: ({ images, prompt }) =>
                        vision.provider === "codex"
                          ? codexCall({
                              e,
                              task: `사진 문항 ${g.id}`,
                              prompt,
                              images,
                              model: vision.model || settings.textModel || undefined,
                              effort: settings.visionEffort || "medium",
                              signal,
                            })
                          : generate({
                              provider: vision.provider,
                              model: vision.model || undefined,
                              images,
                              prompt,
                              apiKey: getKey(vision.provider),
                              signal,
                            }),
                    }),
                  );
                } else if (e.exam === "opic") {
                  // One Codex call writes the whole interview; each question becomes one narration segment.
                  log("info", `OPIc 질문 생성 ${g.count}문항 (시도 ${g.tries})`);
                  Object.assign(
                    g,
                    parseOpicGroup(
                      await codexCall({ e, task: `생성 · ${g.id}`, prompt: opicPrompt(e), signal }),
                      g,
                      e,
                    ),
                  );
                } else if (e.exam === "jlpt") {
                  // One Codex call writes the group (with its illustrations attached), a light call solves it.
                  const pics = g.pictures ?? [];
                  const images = await Promise.all(pics.map((p) => jlptImages.read(p.sha256)));
                  log(
                    "info",
                    `문항 생성 ${g.id} · ${g.kind} (시도 ${g.tries}${pics.length ? `, 그림 ${pics.length}장` : ""})`,
                  );
                  const raw = await codexCall({
                    e,
                    task: `생성 · ${g.id}`,
                    prompt: jlptPrompt(e, g, pics),
                    images: images.length ? images : undefined,
                    model: images.length
                      ? settings.visionModel || settings.textModel || undefined
                      : undefined,
                    effort: images.length ? settings.visionEffort || "medium" : undefined,
                    signal,
                  });
                  const parsed = parseJlptGroup(raw, g, e, pics);
                  const check = checkAnswers(
                    await textCall(jlptSolvePrompt(e, parsed), `정답 확인 · ${g.id}`, true),
                    parsed,
                  );
                  if (!check.ok) throw Object.assign(Error(check.reason), { verify: true });
                  Object.assign(g, parsed);
                } else if (e.fixed || b.fixed === true) {
                  Object.assign(g, fixedGroup(g));
                } else {
                  log("info", `문항 생성 ${g.id} (시도 ${g.tries})`);
                  const parsed = parseGroup(await textCall(groupPrompt(e, g), `생성 · ${g.id}`), g, e);
                  const check = checkAnswers(
                    await textCall(solvePrompt(e, parsed), `정답 확인 · ${g.id}`, true),
                    parsed,
                  );
                  if (!check.ok) throw Object.assign(Error(check.reason), { verify: true });
                  Object.assign(g, parsed);
                }
                Object.assign(g, { verified: true, error: null });
                delete g.lastError;
                log("ok", `문항 ${g.id} 검증 통과`);
                await store.write(e);
              } catch (err) {
                log("error", `문항 ${g.id} 실패: ${errText(err)}`);
                if (err.status === 400 || err.status === 429) {
                  g.tries -= 1;
                  g.error = err.message;
                  await store.write(e);
                  throw err;
                }
                g.lastError = String(err.message ?? "").slice(0, 300);
                if (g.tries < MAX_TRIES) {
                  // Internal retry: regenerate (and for photos, try another bundled photo of a new scene).
                  if (g.photoHash && e.photoPart1) {
                    try {
                      const library = await photos.list();
                      const avoid = e.groups
                        .filter((x) => x.photoHash)
                        .map(
                          (x) =>
                            library.find((p) => p.sha256 === x.photoHash) ?? {
                              sha256: x.photoHash,
                              name: x.photoName ?? "",
                            },
                        );
                      const [next] = await photos.pick(1, await photoUsage(), Math.random, avoid);
                      await writeFile(photoPath(store.root, e.id, g.id), await photos.read(next.sha256), {
                        mode: 0o600,
                      });
                      Object.assign(g, { photoHash: next.sha256, photoName: next.name });
                    } catch {
                      // Keep the current photo and try again.
                    }
                  }
                  g.status = "pending";
                } else {
                  g.status = "failed";
                  g.error = "문항을 만들지 못했습니다. 잠시 뒤 ‘실패 항목 다시 시도’를 눌러 주세요.";
                }
                await store.write(e);
              }
              send(res, { episode: e, more: true });
              return;
            }
            let s;
            // Voice by voice: every line of one voice is read before the next voice starts, so each voice
            // needs about one Live session. The episode is still assembled in question order.
            const provider = settings.liveProvider || "gemini";
            const todo = [];
            for (const group of e.groups.filter((x) => isAudioGroup(e, x) && x.status === "ready"))
              for (const x of group.segments)
                if (b.retrySegment ? x.id === b.retrySegment : x.status !== "ready" && x.status !== "failed")
                  todo.push({ group, x, voice: voiceFor(provider, e, group, x) });
            const pickNext = todo.find((t) => t.voice === lastVoice) ?? todo[0];
            if (pickNext) {
              g = pickNext.group;
              s = pickNext.x;
            }
            if (!s) {
              send(res, { episode: e, more: false });
              return;
            }
            try {
              const args = await liveArgs();
              const voice = voiceFor(args.provider, e, g, s);
              if (voice !== lastVoice)
                log("info", `목소리 ${voice} 차례 (${todo.filter((t) => t.voice === voice).length}개 문장)`);
              lastVoice = voice;
              log("info", `음원 ${s.id} · ${voice} · ${args.model} · "${s.text.slice(0, 80)}"`);
              const liveStarted = Date.now();
              const result = await verifiedNarration(
                speak,
                { ...args, prompt: s.text, voice, signal },
                narrationChecks(args.provider, signal),
              );
              addStats(e, "live", { segments: 1, takes: result.attempts, ms: Date.now() - liveStarted });
              await store.saveAudio(e, s, result);
              Object.assign(s, {
                provider: args.provider,
                model: args.model,
                voice,
                diff: result.diff,
                attempts: result.attempts,
                liveTranscript: result.liveTranscript,
                sttChecked: result.sttChecked,
                reviewed: true,
              });
              delete s.lastTake;
              await store.write(e);
              log(
                "ok",
                `음원 ${s.id} 완료 (${result.attempts}회, 길이 ${s.duration?.toFixed?.(2)}s, 걸린 시간 ${((Date.now() - liveStarted) / 1000).toFixed(1)}s)`,
              );
            } catch (err) {
              log(
                "error",
                `음원 ${s.id} 실패: ${errText(err)}` +
                  (err.last ? ` · 들린 말: "${String(err.last.transcript ?? "").slice(0, 200)}"` : ""),
              );
              if (err.status === 400) throw err;
              const limited = err.status === 429 || err.code === "GEMINI_LIVE_RATE_LIMIT";
              // A quota stop is not the segment's fault: it stays pending and is picked up on the next run.
              if (s.status !== "ready") s.status = limited ? "pending" : "failed";
              if (err.last)
                s.lastTake = {
                  transcript: String(err.last.transcript ?? "").slice(0, 4000),
                  diff: err.last.diff,
                };
              s.error =
                err.code === "NARRATION_MISMATCH"
                  ? "낭독과 대본이 세 번 모두 일치하지 않았습니다."
                  : "Live 생성 실패. 키·모델·할당량을 확인하세요. 다른 공급자로 전환하지 않았습니다.";
              await store.write(e);
              if (err.status === 429 || err.code === "GEMINI_LIVE_RATE_LIMIT") {
                cooldown = Date.now() + 15000;
                throw fail(429, "Live 사용량 한도에 도달했습니다. 완료된 구간은 저장되어 있습니다.");
              }
              if (b.retrySegment) throw fail(502, s.error);
            }
            send(res, { episode: e, more: !b.retrySegment });
            return;
          } finally {
            busy = false;
            res.removeListener("close", close);
          }
        }
        throw fail(404, "API 없음");
      }
      if (!["GET", "HEAD"].includes(req.method)) throw fail(404, "파일 없음");
      const name = path === "/" ? "index.html" : path.slice(1);
      if (
        !/^(?:(?:ui|lib)\/[a-z0-9-]+\.mjs|full-lc-images\/[a-z0-9-]+\.svg|img\/interviewer\/[a-z-]+\.jpg|[a-z0-9-]+\.(?:html|mjs|css|png))$/.test(
          name,
        )
      )
        throw fail(404, "파일 없음");
      const type = {
        ".html": "text/html; charset=utf-8",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".png": "image/png",
        ".svg": "image/svg+xml",
        ".jpg": "image/jpeg",
      }[extname(name)];
      await stream(req, res, join(PUBLIC, name), type);
    } catch (e) {
      if (!e.status || e.status >= 500) log("error", `${req.method} ${req.url}: ${errText(e)}`);
      if (!res.destroyed && !res.headersSent)
        send(
          res,
          {
            ...(e.detail ? { detail: e.detail } : {}),
            error: e.status
              ? e.message
              : e.code === "ENOENT"
                ? "저장된 파일을 찾을 수 없습니다."
                : "작업을 완료하지 못했습니다. 설정과 저장 공간을 확인하세요.",
          },
          e.status || 500,
        );
    }
  });
  const interval = setInterval(() => {
    if (autoUpdate && settings.autoUpdate && Date.now() - lastUpdate > 24 * 3600000) void performUpdate();
  }, 60000);
  interval.unref();
  server.once("close", () => clearInterval(interval));
  if (autoConnect) {
    const connectTimer = setInterval(() => void refreshConnections(), 10 * 60000);
    connectTimer.unref();
    server.once("close", () => clearInterval(connectTimer));
  }
  server.once("listening", () => {
    if (autoConnect) void refreshConnections();
    if (autoUpdate && settings.autoUpdate) void performUpdate();
  });
  server.requestTimeout = 910000;
  server.on("close", () => geminiPool?.closeAll());
  return { server, store };
}
