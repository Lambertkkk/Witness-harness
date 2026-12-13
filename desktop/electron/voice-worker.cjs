/**
 * Voice recognition worker: sherpa-onnx + SenseVoice INT8 with
 * Silero VAD segmentation — the same engine and model family
 * DeepSeek Harness (dsh-experimental-speech-to-text-sensevoice)
 * uses. Runs as a plain Electron-as-node SUBPROCESS (not
 * utilityProcess: onnxruntime's recognizer creation hangs inside
 * utilityProcess services — verified live; DSH likewise uses a
 * managed subprocess). Main owns its lifecycle (lazy fork,
 * 5-minute idle stop, request timeouts), so a native crash/hang in
 * the recognizer can never take the app down.
 *
 * Protocol (fork IPC):
 *   → { type: "init", model, tokens, vad }
 *   → { type: "transcribe", id, wavPath, language }
 *   ← { type: "hello" } | { type: "ready" } | { type: "result", id, text }
 *     | { type: "error", id?, message }
 */
const fs = require("node:fs");
const path = require("node:path");

function loadSherpa() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, "sherpa", "sherpa-onnx-node"));
  }
  candidates.push("sherpa-onnx-node");
  candidates.push(path.join(__dirname, "..", "node_modules", "sherpa-onnx-node"));
  let lastErr = null;
  for (const c of candidates) {
    try {
      return require(c);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("sherpa-onnx-node not found");
}

let sherpa = null;
let recognizer = null;
let detector = null;
let nativeConfig = null;
let ready = false;

const SEGMENT_SECONDS = 30;
const MIN_SILENCE_SECONDS = 0.5;
const VAD_THRESHOLD = 0.5;
const MIN_SPEECH_SECONDS = 0.25;
const ONSET_PADDING_SECONDS = 1.2;
const THREADS = 2;

function init(config) {
  if (ready) return;
  sherpa = loadSherpa();
  nativeConfig = {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: {
        model: config.model,
        language: "auto",
        useInverseTextNormalization: 1,
      },
      tokens: config.tokens,
      numThreads: THREADS,
      provider: "cpu",
      debug: 0,
    },
  };
  recognizer = new sherpa.OfflineRecognizer(nativeConfig);
  detector = new sherpa.Vad(
    {
      sileroVad: {
        model: config.vad,
        threshold: VAD_THRESHOLD,
        minSilenceDuration: MIN_SILENCE_SECONDS,
        minSpeechDuration: MIN_SPEECH_SECONDS,
        maxSpeechDuration: SEGMENT_SECONDS,
        windowSize: 512,
      },
      sampleRate: 16000,
      numThreads: THREADS,
      provider: "cpu",
      debug: 0,
    },
    SEGMENT_SECONDS + MIN_SILENCE_SECONDS + 1,
  );
  ready = true;
}

/** Parse a PCM16 mono WAV (our renderer always writes 16kHz PCM16). */
function readWavSamples(wavPath) {
  const buf = fs.readFileSync(wavPath);
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF") {
    throw new Error("无效的 WAV 文件");
  }
  // Walk chunks to `data` (fmt chunk sizes can vary).
  let offset = 12;
  let dataStart = -1;
  let dataBytes = 0;
  let channels = 1;
  let sampleRate = 16000;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "fmt ") {
      channels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
    } else if (id === "data") {
      dataStart = offset + 8;
      dataBytes = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (dataStart < 0) throw new Error("WAV 缺少 data 数据块");
  if (sampleRate !== 16000) {
    throw new Error(`仅支持 16kHz 录音（收到 ${sampleRate}Hz）`);
  }
  const frames = Math.floor(dataBytes / 2 / Math.max(1, channels));
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const ch0 = buf.readInt16LE(dataStart + i * 2 * channels) / 32768;
    samples[i] = ch0;
  }
  return samples;
}

function transcribe(wavPath, language) {
  const samples = readWavSamples(wavPath);
  if (samples.length === 0) return "";
  // Language hint per recording (SenseVoice: auto/zh/en/ja/ko/yue).
  nativeConfig.modelConfig.senseVoice.language = language || "auto";
  if (typeof recognizer.setConfig === "function") {
    recognizer.setConfig(nativeConfig);
  }
  detector.reset();
  const texts = [];
  const onsetPadding = Math.round(ONSET_PADDING_SECONDS * 16000);
  let isFirstSegment = true;
  const drain = () => {
    while (!detector.isEmpty()) {
      const segment = detector.front(false);
      let speech = segment.samples;
      if (isFirstSegment) {
        isFirstSegment = false;
        const from = Math.max(0, segment.start - onsetPadding);
        if (from < segment.start) {
          const restored = new Float32Array(segment.start - from + speech.length);
          restored.set(samples.subarray(from, segment.start));
          restored.set(speech, segment.start - from);
          speech = restored;
        }
      }
      const stream = recognizer.createStream();
      stream.acceptWaveform({ sampleRate: 16000, samples: speech });
      recognizer.decode(stream);
      texts.push(recognizer.getResult(stream).text.trim());
      detector.pop();
    }
  };
  for (let offset = 0; offset < samples.length; offset += 512) {
    detector.acceptWaveform(samples.subarray(offset, offset + 512));
    drain();
  }
  detector.flush();
  drain();
  return texts.filter(Boolean).join(" ").trim();
}

function send(msg) {
  if (typeof process.send === "function") process.send(msg);
}

/* ---------------- streaming session ----------------
 * One live dictation stream at a time. Audio arrives as PCM16
 * chunks; the VAD detector consumes them incrementally and emits
 * completed segments (each decoded immediately → committed text).
 * Between segment completions, the in-progress window since the
 * last segment is decoded as provisional text so words appear in
 * the input box with ~1s latency instead of only at stop. */
let streamState = null;

function streamDecode(samples, language) {
  nativeConfig.modelConfig.senseVoice.language = language || "auto";
  if (typeof recognizer.setConfig === "function") recognizer.setConfig(nativeConfig);
  const s = recognizer.createStream();
  s.acceptWaveform({ sampleRate: 16000, samples });
  recognizer.decode(s);
  return recognizer.getResult(s).text.trim();
}

function streamDrain(st) {
  const onsetPadding = Math.round(ONSET_PADDING_SECONDS * 16000);
  while (!detector.isEmpty()) {
    const segment = detector.front(false);
    let speech = segment.samples;
    if (st.firstSegment) {
      st.firstSegment = false;
      const from = Math.max(0, segment.start - onsetPadding);
      if (from < segment.start) {
        const restored = new Float32Array(segment.start - from + speech.length);
        restored.set(st.history.subarray(from - st.baseAbs, segment.start - st.baseAbs));
        restored.set(speech, segment.start - from);
        speech = restored;
      }
    }
    const text = streamDecode(speech, st.language);
    if (text) st.committed.push(text);
    st.lastSegEndAbs = segment.start + segment.samples.length;
    detector.pop();
  }
}

function streamProvisional(st) {
  const startIdx = st.lastSegEndAbs - st.baseAbs;
  const window = st.history.subarray(Math.max(0, startIdx));
  if (window.length < 8000) return "";
  try {
    return streamDecode(window, st.language);
  } catch {
    return "";
  }
}

function streamTrimHistory(st) {
  const MAX_HISTORY = 180 * 16000;
  if (st.history.length <= MAX_HISTORY) return;
  const drop = 60 * 16000;
  st.history = st.history.slice(drop);
  st.baseAbs += drop;
}

function streamStart(language) {
  detector.reset();
  if (typeof recognizer.setConfig === "function") {
    nativeConfig.modelConfig.senseVoice.language = language || "auto";
    recognizer.setConfig(nativeConfig);
  }
  streamState = {
    language: language || "auto",
    history: new Float32Array(0),
    baseAbs: 0,
    fedAbs: 0,
    lastSegEndAbs: 0,
    firstSegment: true,
    committed: [],
    lastProvisional: "",
    lastProvisionalAt: 0,
  };
}

function streamChunk(pcmArrayBuffer) {
  const st = streamState;
  if (!st) return;
  const committedBefore = st.committed.length;
  const int16 = new Int16Array(pcmArrayBuffer);
  const samples = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) samples[i] = int16[i] / 32768;
  const merged = new Float32Array(st.history.length + samples.length);
  merged.set(st.history);
  merged.set(samples, st.history.length);
  st.history = merged;
  st.fedAbs += samples.length;
  for (let offset = 0; offset < samples.length; offset += 512) {
    detector.acceptWaveform(samples.subarray(offset, offset + 512));
    streamDrain(st);
  }
  streamTrimHistory(st);
  // Provisional decode is the expensive part (decode of the whole
  // in-progress window): throttle to ~1.25/s and cache the result,
  // otherwise the worker falls behind the 128ms chunk stream and
  // stream-stop queues behind minutes of backlog. Committed segment
  // completions always push an update immediately.
  const now = Date.now();
  const recommitted = st.committed.length !== committedBefore;
  if (recommitted || now - st.lastProvisionalAt >= 800) {
    st.lastProvisional = streamProvisional(st);
    st.lastProvisionalAt = now;
    send({
      type: "stream-update",
      committed: st.committed.join(" "),
      provisional: st.lastProvisional,
    });
  }
}

function streamStop() {
  const st = streamState;
  if (!st) return "";
  detector.flush();
  streamDrain(st);
  const startIdx = st.lastSegEndAbs - st.baseAbs;
  const leftover = st.history.subarray(Math.max(0, startIdx));
  if (leftover.length >= 8000) {
    const tail = streamDecode(leftover, st.language);
    if (tail && !st.committed.includes(tail)) st.committed.push(tail);
  }
  streamState = null;
  return st.committed.filter(Boolean).join(" ").trim();
}

process.on("message", (msg) => {
  try {
    if (msg.type === "init") {
      init(msg);
      send({ type: "ready" });
    } else if (msg.type === "transcribe") {
      if (!ready) throw new Error("语音引擎未就绪");
      const language = ["auto", "zh", "en", "ja", "ko", "yue"].includes(msg.language)
        ? msg.language
        : "auto";
      const text = transcribe(msg.wavPath, language);
      send({ type: "result", id: msg.id, text });
    } else if (msg.type === "stream-start") {
      if (!ready) throw new Error("语音引擎未就绪");
      const language = ["auto", "zh", "en", "ja", "ko", "yue"].includes(msg.language)
        ? msg.language
        : "auto";
      streamStart(language);
      send({ type: "stream-started" });
    } else if (msg.type === "stream-chunk") {
      streamChunk(msg.samples);
    } else if (msg.type === "stream-stop") {
      const text = streamStop();
      send({ type: "stream-final", text });
    } else if (msg.type === "stream-cancel") {
      streamState = null;
      try {
        detector.reset();
      } catch {
        /* ignore */
      }
    }
  } catch (e) {
    send({
      type: "error",
      id: msg && msg.id,
      message: `语音识别失败：${(e && e.message) || String(e)}`,
    });
  }
});

// Announce listener registration so main never posts init into the void.
send({ type: "hello" });
