import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { blobToWav16k } from "../lib/wav";

export type VoicePhase = "idle" | "recording" | "transcribing";

export type VoiceLanguage = "auto" | "zh" | "en";
export type VoiceModelSize = "base" | "small";

export interface VoiceSettings {
  binPath: string;
  modelPath: string;
  language: VoiceLanguage;
  modelSize: VoiceModelSize;
}

const VOICE_SETTINGS_KEY = "witness:voice";

export function readVoiceSettings(): VoiceSettings {
  try {
    const raw = JSON.parse(
      localStorage.getItem(VOICE_SETTINGS_KEY) ?? "{}",
    ) as {
      binPath?: unknown;
      modelPath?: unknown;
      language?: unknown;
      modelSize?: unknown;
    };
    return {
      binPath: typeof raw.binPath === "string" ? raw.binPath : "",
      modelPath: typeof raw.modelPath === "string" ? raw.modelPath : "",
      language:
        raw.language === "zh" || raw.language === "en" ? raw.language : "auto",
      modelSize: raw.modelSize === "small" ? "small" : "base",
    };
  } catch {
    return { binPath: "", modelPath: "", language: "auto", modelSize: "base" };
  }
}

export function writeVoiceSettings(patch: Partial<VoiceSettings>): void {
  try {
    const next = { ...readVoiceSettings(), ...patch };
    localStorage.setItem(VOICE_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable */
  }
}

function pickMimeType(): string | undefined {
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const m of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) return m;
  }
  return undefined;
}

/**
 * Local dictation via whisper.cpp (the Web Speech API does not work
 * in Electron — it depends on Chrome-proprietary Google services and
 * always fails with a network error there). Flow: record with
 * getUserMedia → resample to 16kHz WAV → main-process whisper-cli →
 * final transcript. The callback receives the FINAL transcript only;
 * parents anchor it to the text present when recording started.
 *
 * Interim (quasi-realtime) dictation: while recording, the audio
 * captured so far is re-transcribed every 2.5s and reported through
 * `onPartialText` (full-so-far transcript). Parents anchor it the
 * same way as the final text, so words appear in the input box with
 * a few seconds' lag instead of only after stopping. This is local
 * chunked whisper, not a streaming Web Speech session (Electron has
 * no Google speech service — those SSL handshake errors in the
 * console are Chromium's network stack, not this pipeline).
 */
export function useVoiceInput(
  onFinalText: (text: string) => void,
  onPartialText?: (text: string) => void,
) {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const discardRef = useRef(false);
  const onFinalRef = useRef(onFinalText);
  onFinalRef.current = onFinalText;
  const onPartialRef = useRef(onPartialText);
  onPartialRef.current = onPartialText;
  const interimTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sessionSeqRef = useRef(0);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  // In-flight guard for start(): phase stays "idle" while
  // getUserMedia is pending, so a double-click used to open two
  // recorders and leak the first stream.
  const startingRef = useRef(false);

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  /** Stop recording and DISCARD (submit/unmount paths). */
  const stop = useCallback(() => {
    discardRef.current = true;
    try {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
    } catch {
      /* already stopped */
    }
  }, []);

  const start = useCallback(async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    const voiceTranscribe = window.witness?.voiceTranscribe;
    if (!voiceTranscribe) {
      startingRef.current = false;
      toast.error("语音输入仅在桌面版可用");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      startingRef.current = false;
      toast.error("当前环境没有麦克风访问能力");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      startingRef.current = false;
      toast.error("麦克风权限被拒绝，请允许 Witness 使用麦克风");
      return;
    }
    streamRef.current = stream;
    const chunks: Blob[] = [];
    const mime = pickMimeType();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onerror = () => {
      if (interimTimerRef.current) clearInterval(interimTimerRef.current);
      interimTimerRef.current = null;
      stopTracks();
      setPhase("idle");
      toast.error("录音失败");
    };
    rec.onstop = async () => {
      if (interimTimerRef.current) clearInterval(interimTimerRef.current);
      interimTimerRef.current = null;
      recorderRef.current = null;
      stopTracks();
      if (discardRef.current) {
        discardRef.current = false;
        setPhase("idle");
        return;
      }
      setPhase("transcribing");
      try {
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        if (blob.size === 0) throw new Error("没有录到声音");
        const wav = await blobToWav16k(blob);
        const { binPath, modelPath, language, modelSize } = readVoiceSettings();
        const { text } = await voiceTranscribe({
          data: wav,
          ...(binPath ? { binPath } : {}),
          ...(modelPath ? { modelPath } : {}),
          language,
          modelSize,
        });
        const trimmed = text.trim();
        if (trimmed) onFinalRef.current(trimmed);
        else toast.info("没听清，再试一次");
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "转写失败");
      }
      setPhase("idle");
    };
    discardRef.current = false;
    recorderRef.current = rec;
    const sessionSeq = ++sessionSeqRef.current;
    try {
      // 1s timeslices so partial audio exists for interim ticks.
      rec.start(1000);
      startingRef.current = false;
      setPhase("recording");
    } catch {
      startingRef.current = false;
      stopTracks();
      toast.error("录音启动失败");
      return;
    }
    // Interim ticks: transcribe everything recorded so far. Full-
    // so-far (not sliding window) keeps stitching trivial — each
    // partial simply replaces the previous one. Capped at 90s of
    // recording: beyond that the re-transcribe cost outgrows the
    // benefit and the final transcript on stop still lands whole.
    const startedAt = Date.now();
    let busy = false;
    interimTimerRef.current = setInterval(() => {
      if (busy || discardRef.current) return;
      if (sessionSeqRef.current !== sessionSeq) return;
      if (Date.now() - startedAt > 90_000) {
        if (interimTimerRef.current) clearInterval(interimTimerRef.current);
        interimTimerRef.current = null;
        return;
      }
      if (!onPartialRef.current || chunks.length === 0) return;
      busy = true;
      void (async () => {
        try {
          const blob = new Blob([...chunks], { type: rec.mimeType || "audio/webm" });
          if (blob.size === 0) return;
          const wav = await blobToWav16k(blob);
          const { binPath, modelPath, language, modelSize } = readVoiceSettings();
          const { text } = await voiceTranscribe({
            data: wav,
            ...(binPath ? { binPath } : {}),
            ...(modelPath ? { modelPath } : {}),
            language,
            modelSize,
          });
          const trimmed = text.trim();
          if (
            trimmed &&
            sessionSeqRef.current === sessionSeq &&
            !discardRef.current &&
            recorderRef.current === rec
          ) {
            onPartialRef.current?.(trimmed);
          }
        } catch {
          /* interim is best-effort: a failed tick just skips ahead */
        } finally {
          busy = false;
        }
      })();
    }, 2500);
  }, [stopTracks]);

  const toggle = useCallback(() => {
    if (phaseRef.current === "recording") {
      discardRef.current = false;
      try {
        recorderRef.current?.stop();
      } catch {
        /* already stopped */
      }
      return;
    }
    if (phaseRef.current === "transcribing" || startingRef.current) return;
    void start();
  }, [start]);

  useEffect(
    () => () => {
      discardRef.current = true;
      sessionSeqRef.current += 1;
      if (interimTimerRef.current) clearInterval(interimTimerRef.current);
      interimTimerRef.current = null;
      try {
        recorderRef.current?.stop();
      } catch {
        /* already stopped */
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  return { phase, toggle, stop };
}
