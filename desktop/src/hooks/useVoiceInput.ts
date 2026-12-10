import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { blobToWav16k } from "../lib/wav";

export type VoicePhase = "idle" | "recording" | "transcribing";

export interface VoiceSettings {
  binPath: string;
  modelPath: string;
}

const VOICE_SETTINGS_KEY = "witness:voice";

export function readVoiceSettings(): VoiceSettings {
  try {
    const raw = JSON.parse(
      localStorage.getItem(VOICE_SETTINGS_KEY) ?? "{}",
    ) as { binPath?: unknown; modelPath?: unknown };
    return {
      binPath: typeof raw.binPath === "string" ? raw.binPath : "",
      modelPath: typeof raw.modelPath === "string" ? raw.modelPath : "",
    };
  } catch {
    return { binPath: "", modelPath: "" };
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
 */
export function useVoiceInput(onFinalText: (text: string) => void) {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const discardRef = useRef(false);
  const onFinalRef = useRef(onFinalText);
  onFinalRef.current = onFinalText;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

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
    const voiceTranscribe = window.witness?.voiceTranscribe;
    if (!voiceTranscribe) {
      toast.error("语音输入仅在桌面版可用");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast.error("当前环境没有麦克风访问能力");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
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
      stopTracks();
      setPhase("idle");
      toast.error("录音失败");
    };
    rec.onstop = async () => {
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
        const { binPath, modelPath } = readVoiceSettings();
        const { text } = await voiceTranscribe({
          data: wav,
          ...(binPath ? { binPath } : {}),
          ...(modelPath ? { modelPath } : {}),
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
    try {
      rec.start();
      setPhase("recording");
    } catch {
      stopTracks();
      toast.error("录音启动失败");
    }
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
    if (phaseRef.current === "transcribing") return;
    void start();
  }, [start]);

  useEffect(
    () => () => {
      discardRef.current = true;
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
