import { describe, expect, it } from "vitest";
import {
  computeRmsLevel,
  computeWaveformLevels,
  encodePcmToWavMono16k,
  extensionForAudioMime,
  formatRecordingDuration,
  mergeTranscriptText,
  resamplePcmToInt16Base64,
} from "./audio-recorder";

async function readWavBytes(blob: Blob): Promise<DataView> {
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
  return new DataView(bytes);
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

describe("audio-recorder", () => {
  it("encodes 48 kHz stereo PCM into a valid 16 kHz mono 16-bit WAV", async () => {
    const left = new Float32Array(480).fill(0.5);
    const right = new Float32Array(480).fill(-0.1);
    const wav = encodePcmToWavMono16k([left, right], 48_000);

    expect(wav.type).toBe("audio/wav");
    const view = await readWavBytes(wav);
    expect(readAscii(view, 0, 4)).toBe("RIFF");
    expect(readAscii(view, 8, 4)).toBe("WAVE");
    expect(readAscii(view, 12, 4)).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000); // 16 kHz
    expect(view.getUint16(34, true)).toBe(16); // 16-bit
    expect(readAscii(view, 36, 4)).toBe("data");
    // 480 samples @ 48kHz -> 160 samples @ 16kHz -> 320 bytes PCM
    expect(view.getUint32(40, true)).toBe(320);
    // Average of 0.5 and -0.1 is 0.2 -> ~6553
    expect(Math.abs(view.getInt16(44, true) - Math.round(0.2 * 0x7fff))).toBeLessThanOrEqual(2);
  });

  it("maps mime types and formats recording durations", () => {
    expect(extensionForAudioMime("audio/webm;codecs=opus")).toBe("webm");
    expect(extensionForAudioMime("audio/mp4")).toBe("m4a");
    expect(extensionForAudioMime("audio/ogg;codecs=opus")).toBe("ogg");
    expect(extensionForAudioMime("audio/wav")).toBe("wav");
    expect(formatRecordingDuration(0)).toBe("0:00");
    expect(formatRecordingDuration(9.8)).toBe("0:09");
    expect(formatRecordingDuration(75)).toBe("1:15");
  });

  it("computes RMS level, waveform bar heights, and CJK-friendly transcript merging", () => {
    expect(computeRmsLevel(new Float32Array(0))).toBe(0);
    expect(computeRmsLevel(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);

    const freq = new Uint8Array(64).fill(0);
    freq[4] = 200;
    const bars = computeWaveformLevels(freq, 7);
    expect(bars).toHaveLength(7);
    expect(bars.some((v) => v > 0)).toBe(true);
    expect(bars.every((v) => v >= 0 && v <= 1)).toBe(true);

    expect(mergeTranscriptText("", "你好")).toBe("你好");
    expect(mergeTranscriptText("帮我查", "上月销售额")).toBe("帮我查上月销售额");
    expect(mergeTranscriptText("query", "GMV")).toBe("query GMV");
    expect(mergeTranscriptText("hello ", "world")).toBe("hello world");

    const pcmB64 = resamplePcmToInt16Base64(new Float32Array(480).fill(0.5), 48_000);
    const pcmBytes = Uint8Array.from(atob(pcmB64), (ch) => ch.charCodeAt(0));
    // 480 samples @ 48 kHz -> 160 Int16 samples @ 16 kHz -> 320 bytes.
    expect(pcmBytes.byteLength).toBe(320);
  });
});
