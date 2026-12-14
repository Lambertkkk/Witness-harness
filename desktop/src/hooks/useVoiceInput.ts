import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

export type VoicePhase = "idle" | "recording" | "transcribing";

export type VoiceLanguage = "auto" | "zh" | "en";

export interface VoiceSettings {
  language: VoiceLanguage;
}

const VOICE_SETTINGS_KEY = "witness:voice";

export function readVoiceSettings(): VoiceSettings {
  try {
    const raw = JSON.parse(
      localStorage.getItem(VOICE_SETTINGS_KEY) ?? "{}",
    ) as { language?: unknown };
    return {
      language:
        raw.language === "zh" || raw.language === "en" ? raw.language : "auto",
    };
  } catch {
    return { language: "auto" };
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

/**
 * Streaming local dictation (SenseVoice + sherpa-onnx in the main
 * process; the Web Speech API does not work in Electron — it depends
 * on Chrome-proprietary Google services).
 *
 * Audio is captured with AudioContext at 16kHz (the browser resamples
 * the mic to the requested rate; a streaming linear resampler covers
 * engines that ignore the hint) and PCM16 chunks are pushed to the
 * voice worker as they're captured. The worker VAD-segments live:
 * completed segments arrive as committed text, the in-progress
 * segment as provisional text — both stream into the input box via
 * `onPartialText` (full-so-far) roughly a second behind speech.
 * Stopping returns the final transcript via `onFinalText`.
 */
export function useVoiceInput(
  onFinalText: (text: string) => void,
  onPartialText?: (text: string) => void,
) {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);
  const discardRef = useRef(false);
  const sessionSeqRef = useRef(0);
  const onFinalRef = useRef(onFinalText);
  onFinalRef.current = onFinalText;
  const onPartialRef = useRef(onPartialText);
  onPartialRef.current = onPartialText;
  // Last streamed combined text: stop fallback when the final
  // response is empty/late (never throw away already-shown words).
  const lastStreamTextRef = useRef("");
  // In-flight guard for start(): phase stays "idle" while
  // getUserMedia is pending, so a double-click must not open two
  // captures.
  const startingRef = useRef(false);
  // Streaming resampler carry (only used when the context rate
  // isn't already 16kHz).
  const resampleCarryRef = useRef<{ prev: number; phase: number } | null>(null);

  const teardownCapture = useCallback(() => {
    try {
      processorRef.current?.disconnect();
    } catch {
      /* already disconnected */
    }
    try {
      sourceRef.current?.disconnect();
    } catch {
      /* already disconnected */
    }
    try {
      gainRef.current?.disconnect();
    } catch {
      /* already disconnected */
    }
    processorRef.current = null;
    sourceRef.current = null;
    gainRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    const ctx = ctxRef.current;
    ctxRef.current = null;
    if (ctx) void ctx.close().catch(() => {});
    unsubRef.current?.();
    unsubRef.current = null;
  }, []);

  const finishRecording = useCallback(
    async (discard: boolean) => {
      sessionSeqRef.current += 1;
      teardownCapture();
      if (discard) {
        discardRef.current = true;
        window.witness?.voiceStreamCancel?.();
        setPhase("idle");
        return;
      }
      setPhase("transcribing");
      try {
        const { text } = (await window.witness?.voiceStreamStop?.()) ?? { text: "" };
        const trimmed = text.trim() || lastStreamTextRef.current.trim();
        if (trimmed) onFinalRef.current(trimmed);
        else toast.info("没听清，再试一次");
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "转写失败");
      }
      setPhase("idle");
    },
    [teardownCapture],
  );

  /** Stop recording and DISCARD (submit/unmount paths). */
  const stop = useCallback(() => {
    void finishRecording(true);
  }, [finishRecording]);

  const start = useCallback(async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    const bridge = window.witness;
    if (!bridge?.voiceStreamStart || !bridge?.voiceStreamChunk) {
      startingRef.current = false;
      toast.error("语音输入仅在桌面版可用");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      startingRef.current = false;
      toast.error("当前环境没有麦克风访问能力");
      return;
    }
    // Claim the session BEFORE the await: an unmount during
    // getUserMedia bumps the seq, which the post-await check sees.
    const sessionSeq = ++sessionSeqRef.current;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      startingRef.current = false;
      toast.error("麦克风权限被拒绝，请允许 Witness 使用麦克风");
      return;
    }
    // Unmount/restart during the getUserMedia await bumps the seq:
    // release this just-acquired mic stream instead of leaking it.
    if (sessionSeqRef.current !== sessionSeq) {
      stream.getTracks().forEach((t) => t.stop());
      startingRef.current = false;
      return;
    }
    // Publish the stream to the ref NOW: teardownCapture (unmount /
    // stop during the ctx.resume()/voiceStreamStart awaits below)
    // stops tracks via streamRef — assigning only after those awaits
    // leaked the mic when unmount landed in between.
    streamRef.current = stream;
    discardRef.current = false;
    try {
      const ctx = new AudioContext({ sampleRate: 16000 });
      ctxRef.current = ctx;
      await ctx.resume();
      // Subscribe BEFORE starting the worker stream so no early
      // update is missed.
      lastStreamTextRef.current = "";
      unsubRef.current =
        bridge.onVoiceStreamUpdate?.((u) => {
          if (sessionSeqRef.current !== sessionSeq || discardRef.current) return;
          const text = [u.committed, u.provisional].filter(Boolean).join(" ");
          if (text.trim()) {
            lastStreamTextRef.current = text.trim();
            onPartialRef.current?.(text.trim());
          }
        }) ?? null;
      const { language } = readVoiceSettings();
      await bridge.voiceStreamStart({ language });
      if (sessionSeqRef.current !== sessionSeq) {
        // Superseded while awaiting (unmounted / restarted): unwind.
        bridge.voiceStreamCancel?.();
        teardownCapture();
        startingRef.current = false;
        return;
      }
      streamRef.current = stream;
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(2048, 1, 1);
      // ScriptProcessor only fires when connected to a destination;
      // route through a zero-gain node so captured audio never
      // plays back through the speakers.
      const gain = ctx.createGain();
      gain.gain.value = 0;
      sourceRef.current = source;
      processorRef.current = processor;
      gainRef.current = gain;
      const ratio = ctx.sampleRate / 16000;
      resampleCarryRef.current = null;
      processor.onaudioprocess = (e) => {
        if (sessionSeqRef.current !== sessionSeq || discardRef.current) return;
        let samples = e.inputBuffer.getChannelData(0);
        if (ratio !== 1) {
          const carry = resampleCarryRef.current;
          const combined =
            carry === null
              ? samples
              : (() => {
                  const arr = new Float32Array(samples.length + 1);
                  arr[0] = carry.prev;
                  arr.set(samples, 1);
                  return arr;
                })();
          const startPhase = carry === null ? 0 : carry.phase;
          const outLen = Math.max(
            0,
            Math.floor((combined.length - 1 - startPhase) / ratio),
          );
          const out = new Float32Array(outLen);
          for (let i = 0; i < outLen; i++) {
            const pos = startPhase + i * ratio;
            const idx = Math.floor(pos);
            const frac = pos - idx;
            out[i] = combined[idx]! * (1 - frac) + combined[idx + 1]! * frac;
          }
          resampleCarryRef.current = {
            prev: samples[samples.length - 1] ?? 0,
            phase: startPhase + outLen * ratio - Math.floor(startPhase + outLen * ratio),
          };
          samples = out;
        }
        const pcm = new Int16Array(samples.length);
        for (let i = 0; i < samples.length; i++) {
          const v = Math.max(-1, Math.min(1, samples[i]!));
          pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
        }
        bridge.voiceStreamChunk?.(pcm.buffer as ArrayBuffer);
      };
      source.connect(processor);
      processor.connect(gain);
      gain.connect(ctx.destination);
      startingRef.current = false;
      setPhase("recording");
    } catch (e) {
      startingRef.current = false;
      stream.getTracks().forEach((t) => t.stop());
      teardownCapture();
      toast.error(e instanceof Error ? e.message : "录音启动失败");
    }
  }, [teardownCapture]);

  const toggle = useCallback(() => {
    if (phaseRef.current === "recording") {
      void finishRecording(false);
      return;
    }
    if (phaseRef.current === "transcribing" || startingRef.current) return;
    void start();
  }, [finishRecording, start]);

  useEffect(
    () => () => {
      discardRef.current = true;
      sessionSeqRef.current += 1;
      window.witness?.voiceStreamCancel?.();
      teardownCapture();
    },
    [teardownCapture],
  );

  return { phase, toggle, stop };
}
