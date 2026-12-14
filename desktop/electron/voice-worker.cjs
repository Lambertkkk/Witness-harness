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
  if (
    buf.length < 44 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("无效的 WAV 文件");
  }
  // Walk chunks to `data` (fmt chunk sizes can vary), validating the
  // format fields we depend on instead of assuming PCM16 layout.
  let offset = 12;
  let dataStart = -1;
  let dataBytes = 0;
  let haveFmt = false;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (offset + 8 + size > buf.length && id !== "data") break;
    if (id === "fmt ") {
      const fmtStart = offset + 8;
      if (size < 16 || fmtStart + 16 > buf.length) {
        throw new Error("WAV fmt 数据块损坏");
      }
      audioFormat = buf.readUInt16LE(fmtStart);
      channels = buf.readUInt16LE(fmtStart + 2);
      sampleRate = buf.readUInt32LE(fmtStart + 4);
      bitsPerSample = buf.readUInt16LE(fmtStart + 14);
      haveFmt = true;
    } else if (id === "data") {
      dataStart = offset + 8;
      // Clamp to bytes actually present (truncated writes).
      dataBytes = Math.min(size, buf.length - dataStart);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (!haveFmt) throw new Error("WAV 缺少 fmt 数据块");
  if (audioFormat !== 1 || bitsPerSample !== 16) {
    throw new Error(`仅支持 16 位 PCM WAV（收到格式 ${audioFormat}/${bitsPerSample} 位）`);
  }
  if (channels < 1 || channels > 2) {
    throw new Error(`WAV 声道数不支持（收到 ${channels}）`);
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

/** Materialize an absolute [fromAbs, toAbs) range from the chunk list.
 *  Chunks are kept as received (no whole-history copy per 128ms chunk);
 *  only the requested window — onset padding or the provisional decode
 *  window — is copied, once, at decode time. */
function streamSlice(st, fromAbs, toAbs) {
  const start = Math.max(fromAbs, st.baseAbs);
  const end = Math.min(toAbs, st.baseAbs + st.historyLen);
  if (end <= start) return new Float32Array(0);
  const out = new Float32Array(end - start);
  let cursor = st.baseAbs;
  let written = 0;
  for (const chunk of st.chunks) {
    const chunkEnd = cursor + chunk.length;
    if (chunkEnd > start && cursor < end) {
      const s = Math.max(0, start - cursor);
      const e = Math.min(chunk.length, end - cursor);
      out.set(chunk.subarray(s, e), written);
      written += e - s;
    }
    cursor = chunkEnd;
    if (cursor >= end) break;
  }
  return out;
}

function streamDrain(st) {
  const onsetPadding = Math.round(ONSET_PADDING_SECONDS * 16000);
  while (!detector.isEmpty()) {
    const segment = detector.front(false);
    let speech = segment.samples;
    if (st.firstSegment) {
      st.firstSegment = false;
      const from = Math.max(st.baseAbs, segment.start - onsetPadding);
      if (from < segment.start) {
        const prefix = streamSlice(st, from, segment.start);
        const restored = new Float32Array(prefix.length + speech.length);
        restored.set(prefix);
        restored.set(speech, prefix.length);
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
  // Cap the provisional decode window: an in-progress segment can
  // run to the VAD max (30s), and re-decoding the whole growing
  // window every 800ms is O(n^2) — the worker falls behind the live
  // chunk stream on long utterances. Provisional is preview-only
  // (committed segments + the stop-time tail decode stay exact),
  // so trailing ~12s is enough to feel live.
  const PROVISIONAL_MAX = 12 * 16000;
  const from = Math.max(st.lastSegEndAbs, st.fedAbs - PROVISIONAL_MAX);
  const window = streamSlice(st, from, st.fedAbs);
  if (window.length < 8000) return "";
  try {
    return streamDecode(window, st.language);
  } catch {
    return "";
  }
}

function streamTrimHistory(st) {
  const MAX_HISTORY = 180 * 16000;
  const KEEP = 120 * 16000;
  if (st.historyLen <= MAX_HISTORY) return;
  while (st.historyLen > KEEP && st.chunks.length > 1) {
    const dropped = st.chunks.shift();
    st.baseAbs += dropped.length;
    st.historyLen -= dropped.length;
  }
}

function streamStart(language) {
  detector.reset();
  if (typeof recognizer.setConfig === "function") {
    nativeConfig.modelConfig.senseVoice.language = language || "auto";
    recognizer.setConfig(nativeConfig);
  }
  streamState = {
    language: language || "auto",
    chunks: [],
    historyLen: 0,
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
  st.chunks.push(samples);
  st.historyLen += samples.length;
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
  const leftover = streamSlice(st, st.lastSegEndAbs, st.fedAbs);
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
