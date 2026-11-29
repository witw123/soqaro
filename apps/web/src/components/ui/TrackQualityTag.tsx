import { resolveTrackQualityDisplay, type TrackQualityInput } from "@/lib/domain/track-quality";

export function TrackQualityTag({
  track,
  className = ""
}: {
  track: TrackQualityInput | null | undefined;
  className?: string;
}) {
  const display = resolveTrackQualityDisplay(track);
  if (!display) return null;

  const toneClass =
    display.tier === "hires" || display.tier === "lossless"
      ? "border-[var(--blue-6)] bg-[var(--blue-2)] text-[var(--blue-11)]"
      : "border-[var(--slate-6)] bg-[var(--slate-2)] text-[var(--slate-11)]";

  return (
    <span
      data-testid="track-quality-tag"
      className={`inline-flex shrink-0 items-center rounded border-[0.5px] px-1.5 py-0.5 text-xs leading-none font-mono tabular-nums ${toneClass} ${className}`}
      title={`音质 ${display.label}`}
    >
      {display.label}
    </span>
  );
}
