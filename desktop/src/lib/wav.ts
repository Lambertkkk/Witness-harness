/**
 * Minimal WAV helpers for dictation: encode mono 16-bit PCM WAV
 * (what whisper-cli wants) and resample a recorded blob to 16kHz
 * mono PCM via WebAudio. No dependencies.
 */

/** Encode Float32 mono samples as a 16-bit PCM WAV (44-byte header). */
export function encodeWavPcm16(
  samples: Float32Array,
  sampleRate = 16_000,
): ArrayBuffer {
  const numChannels = 1;
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVEfmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 8 * bytesPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }
  return buffer;
}

/** Decode a recorded blob (webm/opus/mp4…) and resample to 16kHz mono WAV. */
export async function blobToWav16k(blob: Blob): Promise<ArrayBuffer> {
  const AC =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AC) throw new Error("当前环境不支持音频解码");
  const ctx = new AC();
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const frames = Math.max(1, Math.ceil(decoded.duration * 16_000));
    const offline = new OfflineAudioContext(1, frames, 16_000);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    // Stereo recordings collapse equally into both channels; channel 0
    // of the 1-channel render is the mono mixdown OfflineAudioContext
    // produces from a stereo source connected to a mono destination.
    src.connect(offline.destination);
    src.start();
    const rendered = await offline.startRendering();
    return encodeWavPcm16(rendered.getChannelData(0), 16_000);
  } finally {
    void ctx.close().catch(() => {});
  }
}
