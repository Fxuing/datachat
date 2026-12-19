export interface VoiceWaveformProps {
  /** Normalized bar amplitudes in `[0, 1]`. */
  levels: number[];
  className?: string;
}

const BAR_WIDTH = 2;
const BAR_GAP = 2;
const VIEW_HEIGHT = 16;
const MIN_BAR_HEIGHT = 3;
const MAX_BAR_HEIGHT = 14;

/** Live audio-reactive SVG waveform rendered inside the recording control pill. */
export function VoiceWaveform({ levels, className }: VoiceWaveformProps) {
  const count = levels.length;
  const viewWidth = count > 0 ? count * BAR_WIDTH + (count - 1) * BAR_GAP : 0;

  return (
    <svg
      width={viewWidth}
      height={VIEW_HEIGHT}
      viewBox={`0 0 ${viewWidth} ${VIEW_HEIGHT}`}
      className={className}
      aria-hidden
    >
      {levels.map((level, index) => {
        const clamped = Math.max(0, Math.min(1, level));
        // Slight center bias keeps resting bars looking balanced like a classic voice bar.
        const centerWeight = 0.72 + 0.28 * Math.sin(((index + 0.5) / Math.max(1, count)) * Math.PI);
        const height = Math.max(
          MIN_BAR_HEIGHT,
          MIN_BAR_HEIGHT + (MAX_BAR_HEIGHT - MIN_BAR_HEIGHT) * clamped * centerWeight,
        );
        const y = (VIEW_HEIGHT - height) / 2;
        return (
          <rect
            key={index}
            x={index * (BAR_WIDTH + BAR_GAP)}
            y={y}
            width={BAR_WIDTH}
            height={height}
            rx={1}
            fill="currentColor"
          />
        );
      })}
    </svg>
  );
}
