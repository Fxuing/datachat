const TARGET_SAMPLE_RATE = 16_000;

const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
];

export function isAudioRecordingSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined"
  );
}

export function pickSupportedAudioMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  return MIME_CANDIDATES.find((mime) => {
    try {
      return MediaRecorder.isTypeSupported(mime);
    } catch {
      return false;
    }
  });
}

export function extensionForAudioMime(mimeType: string): string {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base === "audio/wav" || base === "audio/x-wav" || base === "audio/wave") return "wav";
  if (base === "audio/ogg" || base === "audio/opus") return "ogg";
  if (base === "audio/mp4" || base === "audio/m4a" || base === "audio/x-m4a" || base === "video/mp4") {
    return "m4a";
  }
  if (base === "audio/mpeg" || base === "audio/mp3") return "mp3";
  if (base === "audio/flac" || base === "audio/x-flac") return "flac";
  return "webm";
}

export function formatRecordingDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let i = 0; i < value.length; i += 1) {
    view.setUint8(offset + i, value.charCodeAt(i));
  }
}

/**
 * Downmixes/resamples PCM channels to 16 kHz mono 16-bit signed WAV so vLLM /
 * OpenAI-compatible ASR servers can decode recordings even without ffmpeg.
 */
export function encodePcmToWavMono16k(channels: Float32Array[], inputSampleRate: number): Blob {
  const channelCount = channels.length;
  const inputLength = channels[0]?.length ?? 0;
  if (channelCount === 0 || inputLength === 0 || inputSampleRate <= 0) {
    return new Blob([buildWavHeader(0, TARGET_SAMPLE_RATE)], { type: "audio/wav" });
  }

  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const outputLength = Math.max(1, Math.round(inputLength / ratio));
  const pcm = new Int16Array(outputLength);

  for (let outIdx = 0; outIdx < outputLength; outIdx += 1) {
    let sample = 0;
    if (ratio >= 1) {
      const start = Math.floor(outIdx * ratio);
      const end = Math.min(inputLength, Math.max(start + 1, Math.floor((outIdx + 1) * ratio)));
      let count = 0;
      for (let i = start; i < end; i += 1) {
        let sum = 0;
        for (let ch = 0; ch < channelCount; ch += 1) {
          sum += channels[ch]![i] ?? 0;
        }
        sample += sum / channelCount;
        count += 1;
      }
      sample = count > 0 ? sample / count : 0;
    } else {
      const pos = outIdx * ratio;
      const idx0 = Math.floor(pos);
      const idx1 = Math.min(inputLength - 1, idx0 + 1);
      const frac = pos - idx0;
      let sum = 0;
      for (let ch = 0; ch < channelCount; ch += 1) {
        const s0 = channels[ch]![idx0] ?? 0;
        const s1 = channels[ch]![idx1] ?? s0;
        sum += s0 + (s1 - s0) * frac;
      }
      sample = sum / channelCount;
    }

    const clamped = Math.max(-1, Math.min(1, sample));
    pcm[outIdx] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }

  const header = buildWavHeader(pcm.byteLength, TARGET_SAMPLE_RATE);
  return new Blob([header, pcm.buffer], { type: "audio/wav" });
}

function buildWavHeader(dataBytes: number, sampleRate: number): ArrayBuffer {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate (sampleRate * channels * bytesPerSample)
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeAscii(view, 36, "data");
  view.setUint32(40, dataBytes, true);
  return header;
}

/**
 * Converts a MediaRecorder blob into a 16 kHz mono WAV File when AudioContext
 * decoding is available; otherwise preserves the original container and extension.
 */
export async function prepareAudioUploadFile(blob: Blob): Promise<File> {
  const AudioCtx =
    typeof window !== "undefined"
      ? window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;

  if (AudioCtx && typeof blob.arrayBuffer === "function") {
    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioCtx();
      const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
      const channels: Float32Array[] = [];
      for (let ch = 0; ch < decoded.numberOfChannels; ch += 1) {
        channels.push(decoded.getChannelData(ch));
      }
      const wavBlob = encodePcmToWavMono16k(channels, decoded.sampleRate);
      return new File([wavBlob], "recording.wav", { type: "audio/wav" });
    } catch {
      // Fall back to sending the raw recorded container to the server.
    } finally {
      if (ctx && typeof ctx.close === "function") {
        await ctx.close().catch(() => undefined);
      }
    }
  }

  const ext = extensionForAudioMime(blob.type);
  const normalizedType = blob.type.split(";")[0]?.trim() || (ext === "wav" ? "audio/wav" : "audio/webm");
  return new File([blob], `recording.${ext}`, { type: normalizedType });
}

export const SPEECH_RMS_THRESHOLD = 0.015;
export const WAVEFORM_BAR_COUNT = 7;

export function computeRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const val = samples[i] ?? 0;
    sumSq += val * val;
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Maps an AnalyserNode frequency spectrum into normalized bar amplitudes (0..1)
 * focused on human voice bands so the SVG waveform moves vividly with speech.
 */
export function computeWaveformLevels(
  frequencyData: Uint8Array,
  barCount = WAVEFORM_BAR_COUNT,
): number[] {
  if (barCount <= 0) return [];
  if (frequencyData.length === 0) return Array.from({ length: barCount }, () => 0);

  // Skip bin 0 (DC offset) and focus on the lower half where speech energy dominates.
  const startBin = Math.min(1, frequencyData.length - 1);
  const usableBins = Math.max(barCount, Math.floor(frequencyData.length * 0.5));
  const endBin = Math.min(frequencyData.length, startBin + usableBins);
  const span = Math.max(1, endBin - startBin);
  const step = span / barCount;

  const levels: number[] = [];
  for (let i = 0; i < barCount; i += 1) {
    const binStart = Math.floor(startBin + i * step);
    const binEnd = Math.min(endBin, Math.max(binStart + 1, Math.floor(startBin + (i + 1) * step)));
    let sum = 0;
    let count = 0;
    for (let b = binStart; b < binEnd; b += 1) {
      sum += frequencyData[b] ?? 0;
      count += 1;
    }
    const raw = count > 0 ? sum / (count * 255) : 0;
    // Slight curve boosts quiet speech while keeping peaks within [0, 1].
    const shaped = Math.min(1, Math.pow(Math.max(0, raw * 1.45), 0.85));
    levels.push(shaped);
  }
  return levels;
}

/** Joins two transcript chunks smoothly without inserting awkward spaces between CJK characters. */
export function mergeTranscriptText(base: string, addition: string): string {
  const next = addition.trim();
  if (!next) return base;
  if (!base) return next;
  const needsSpace =
    !/\s$/.test(base) && /[A-Za-z0-9]$/.test(base) && /^[A-Za-z0-9]/.test(next);
  return `${base}${needsSpace ? " " : ""}${next}`;
}

export interface LiveAudioSession {
  readonly sampleRate: number;
  getTotalSamples: () => number;
  getCurrentRms: () => number;
  getLevels: (barCount?: number) => number[];
  hasSpeechInRange: (startSample: number, endSample?: number, threshold?: number) => boolean;
  exportWavFile: (startSample?: number, endSample?: number) => File | null;
  close: () => Promise<void>;
}

interface CapturedChunk {
  start: number;
  end: number;
  rms: number;
  samples: Float32Array;
}

export function resamplePcmToInt16Base64(samples: Float32Array, inputSampleRate: number): string {
  if (samples.length === 0 || inputSampleRate <= 0) return "";
  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const outputLength = Math.max(1, Math.round(samples.length / ratio));
  const pcm = new Int16Array(outputLength);

  for (let outIdx = 0; outIdx < outputLength; outIdx += 1) {
    let sample = 0;
    if (ratio >= 1) {
      const start = Math.floor(outIdx * ratio);
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((outIdx + 1) * ratio)));
      let count = 0;
      for (let i = start; i < end; i += 1) {
        sample += samples[i] ?? 0;
        count += 1;
      }
      sample = count > 0 ? sample / count : 0;
    } else {
      const pos = outIdx * ratio;
      const idx0 = Math.floor(pos);
      const idx1 = Math.min(samples.length - 1, idx0 + 1);
      const frac = pos - idx0;
      const s0 = samples[idx0] ?? 0;
      const s1 = samples[idx1] ?? s0;
      sample = s0 + (s1 - s0) * frac;
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    pcm[outIdx] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }

  const bytes = new Uint8Array(pcm.buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Attaches an AudioContext + AnalyserNode + ScriptProcessorNode to a live mic
 * stream so we can animate a real-time SVG waveform, slice PCM into 16 kHz mono
 * WAV chunks for REST preview, or forward live PCM16 frames over WebSocket.
 */
export function createLiveAudioSession(
  stream: MediaStream,
  options: { onPcmChunk?: (samples: Float32Array, sampleRate: number) => void } = {},
): LiveAudioSession | null {
  const AudioCtx =
    typeof window !== "undefined"
      ? window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioCtx) return null;

  let ctx: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  let processor: ScriptProcessorNode | null = null;
  let silentGain: GainNode | null = null;

  try {
    ctx = new AudioCtx();
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      void ctx.resume().catch(() => undefined);
    }
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.62;
    source.connect(analyser);

    const frequencyBuffer = new Uint8Array(analyser.frequencyBinCount);
    const chunks: CapturedChunk[] = [];
    let totalSamples = 0;
    let currentRms = 0;

    if (typeof ctx.createScriptProcessor === "function" && typeof ctx.createGain === "function") {
      processor = ctx.createScriptProcessor(4096, 1, 1);
      silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      processor.onaudioprocess = (event: AudioProcessingEvent) => {
        const input = event.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        const rms = computeRmsLevel(copy);
        currentRms = rms;
        const start = totalSamples;
        totalSamples += copy.length;
        chunks.push({ start, end: totalSamples, rms, samples: copy });
        options.onPcmChunk?.(copy, ctx?.sampleRate || 48_000);
      };
    }

    const sampleRate = ctx.sampleRate || 48_000;

    return {
      sampleRate,
      getTotalSamples: () => totalSamples,
      getCurrentRms: () => currentRms,
      getLevels: (barCount = WAVEFORM_BAR_COUNT) => {
        if (!analyser) return Array.from({ length: barCount }, () => 0);
        analyser.getByteFrequencyData(frequencyBuffer);
        return computeWaveformLevels(frequencyBuffer, barCount);
      },
      hasSpeechInRange: (
        startSample: number,
        endSample = totalSamples,
        threshold = SPEECH_RMS_THRESHOLD,
      ) => {
        for (const chunk of chunks) {
          if (chunk.end <= startSample) continue;
          if (chunk.start >= endSample) break;
          if (chunk.rms >= threshold) return true;
        }
        return false;
      },
      exportWavFile: (startSample = 0, endSample = totalSamples) => {
        const clampedStart = Math.max(0, startSample);
        const clampedEnd = Math.min(totalSamples, endSample);
        const length = clampedEnd - clampedStart;
        if (length <= 0) return null;
        const merged = new Float32Array(length);
        let writeOffset = 0;
        for (const chunk of chunks) {
          if (chunk.end <= clampedStart) continue;
          if (chunk.start >= clampedEnd) break;
          const sliceStart = Math.max(0, clampedStart - chunk.start);
          const sliceEnd = Math.min(chunk.samples.length, clampedEnd - chunk.start);
          if (sliceEnd > sliceStart) {
            merged.set(chunk.samples.subarray(sliceStart, sliceEnd), writeOffset);
            writeOffset += sliceEnd - sliceStart;
          }
        }
        if (writeOffset <= 0) return null;
        const wavBlob = encodePcmToWavMono16k([merged.subarray(0, writeOffset)], sampleRate);
        return new File([wavBlob], "recording.wav", { type: "audio/wav" });
      },
      close: async () => {
        if (processor) {
          processor.onaudioprocess = null;
          try {
            processor.disconnect();
          } catch {
            // Ignore disconnect errors on teardown.
          }
        }
        try {
          silentGain?.disconnect();
          analyser?.disconnect();
          source?.disconnect();
        } catch {
          // Ignore disconnect errors on teardown.
        }
        if (ctx && typeof ctx.close === "function") {
          await ctx.close().catch(() => undefined);
        }
      },
    };
  } catch {
    if (ctx && typeof ctx.close === "function") {
      void ctx.close().catch(() => undefined);
    }
    return null;
  }
}
