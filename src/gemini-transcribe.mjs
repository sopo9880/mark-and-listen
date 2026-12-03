// Speech-to-text over Gemini Live (input audio transcription). The app uses Gemini only through Live, so a
// learner's recorded answer is sent as one manual activity (activityStart → PCM → activityEnd) and the
// session's inputTranscription is collected. The model is told to answer with one word; its reply is ignored.
import { LIVE_URL, defaultWebSocketFactory, rateLimitError, GeminiLiveError } from "./gemini-live.mjs";

const CHUNK_BYTES = 16000 * 2; // one second of 16 kHz mono PCM
const MAX_SECONDS = 360;

/** 16-bit mono PCM and its rate from a WAV produced by the app (validated by the caller). */
export function pcmOfWav(wav) {
  return { rate: wav.readUInt32LE(24), pcm: wav.subarray(44) };
}

/**
 * Tries a manual activity first (one turn for the whole answer); if that fails or hears nothing, falls back to
 * the model's own voice-activity detection with audioStreamEnd, as some Live models accept only that.
 */
export async function transcribeWithGeminiLive(args) {
  let first;
  try {
    const r = await transcribeOnce({ ...args, mode: "manual" });
    if (r.transcript) return r;
  } catch (err) {
    first = err;
    if (err?.code === "GEMINI_LIVE_RATE_LIMIT" || args.signal?.aborted) throw err;
  }
  try {
    return await transcribeOnce({ ...args, mode: "auto" });
  } catch (err) {
    throw first ? new Error(`${err.message} (첫 시도: ${first.message})`) : err;
  }
}

async function transcribeOnce({
  mode = "manual",
  model,
  apiKey,
  wav,
  signal,
  webSocketFactory = defaultWebSocketFactory,
  quietMs = 4000,
  timeoutMs = 120000,
} = {}) {
  const modelId = String(model ?? "")
    .trim()
    .replace(/^models\//, "");
  if (!/^gemini-[A-Za-z0-9.-]{1,100}$/.test(modelId)) throw new Error("Invalid Gemini Live model ID.");
  const key = String(apiKey ?? "").trim();
  if (!key) throw new Error("Gemini API 키가 필요합니다.");
  const { rate, pcm } = pcmOfWav(wav);
  if (pcm.length > rate * 2 * MAX_SECONDS) throw new Error("답변 녹음이 너무 깁니다.");

  return new Promise((resolve, reject) => {
    let socket;
    try {
      socket = webSocketFactory(LIVE_URL, key);
      // Node's WebSocket delivers binary frames as Blob unless told otherwise; Live sends JSON as binary frames.
      socket.binaryType = "arraybuffer";
    } catch {
      reject(new Error("Could not connect to Gemini Live."));
      return;
    }
    let done = false,
      sent = false,
      text = "",
      quiet = null;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      clearTimeout(quiet);
      signal?.removeEventListener("abort", onAbort);
      try {
        socket.close();
      } catch {
        /* closed */
      }
      if (err) reject(err);
      else resolve(value);
    };
    const settle = () => finish(null, { transcript: text.replace(/\s+/g, " ").trim(), model: modelId });
    const onAbort = () => finish(new Error("전사가 취소되었습니다."));
    const deadline = setTimeout(
      () =>
        text ? settle() : finish(new GeminiLiveError("GEMINI_LIVE_TIMEOUT", "Gemini Live 전사 시간 초과")),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });

    socket.addEventListener(
      "open",
      () => {
        socket.send(
          JSON.stringify({
            setup: {
              model: `models/${modelId}`,
              generationConfig: { responseModalities: ["AUDIO"] },
              systemInstruction: {
                parts: [
                  {
                    text: "You receive a recorded spoken answer from a language test. Do not answer it, correct it or continue it. When it ends, say only: OK.",
                  },
                ],
              },
              inputAudioTranscription: {},
              ...(mode === "manual"
                ? { realtimeInputConfig: { automaticActivityDetection: { disabled: true } } }
                : {}),
            },
          }),
        );
      },
      { once: true },
    );

    socket.addEventListener("message", async (event) => {
      if (done) return;
      let m;
      try {
        const data = event.data;
        const raw =
          typeof data === "string"
            ? data
            : typeof data?.text === "function"
              ? await data.text()
              : Buffer.from(data).toString("utf8");
        m = JSON.parse(raw);
      } catch {
        finish(new Error("Gemini Live returned an unreadable message."));
        return;
      }
      if (done) return;
      if (m.error) {
        const code = m.error.code;
        if (code === 429 || m.error.status === "RESOURCE_EXHAUSTED") finish(rateLimitError());
        else finish(new Error("Gemini Live rejected the transcription request."));
        return;
      }
      if (m.setupComplete && !sent) {
        sent = true;
        try {
          if (mode === "manual") socket.send(JSON.stringify({ realtimeInput: { activityStart: {} } }));
          for (let i = 0; i < pcm.length; i += CHUNK_BYTES)
            socket.send(
              JSON.stringify({
                realtimeInput: {
                  audio: {
                    mimeType: `audio/pcm;rate=${rate}`,
                    data: pcm.subarray(i, i + CHUNK_BYTES).toString("base64"),
                  },
                },
              }),
            );
          socket.send(
            JSON.stringify({
              realtimeInput: mode === "manual" ? { activityEnd: {} } : { audioStreamEnd: true },
            }),
          );
        } catch {
          finish(new Error("Gemini Live could not receive the recording."));
        }
        return;
      }
      const c = m.serverContent;
      if (c?.inputTranscription?.text) {
        text += c.inputTranscription.text;
        // Transcription can trail the model's reply: settle after a quiet moment.
        clearTimeout(quiet);
        quiet = setTimeout(settle, quietMs);
      }
      if (c?.turnComplete && text) {
        clearTimeout(quiet);
        quiet = setTimeout(settle, Math.min(quietMs, 1500));
      }
      if (m.goAway) text ? settle() : finish(new Error("Gemini Live ended the session early."));
    });
    socket.addEventListener("error", () => finish(new Error("Gemini Live connection failed.")));
    socket.addEventListener("close", (event) => {
      if (done) return;
      if (text) settle();
      else if (event.code === 1013) finish(rateLimitError());
      else finish(new Error("Gemini Live closed before the transcription was complete."));
    });
  });
}
