import { AudioWaveform } from "lucide-react";
import { cn } from "../lib/utils";

/**
 * Dark-sidebar case score + intake progress.
 *
 * The score numeral is a brand moment — Playfair display serif, gold tier
 * caption — while the segmented progress bar underneath tracks checklist
 * coverage (gold for covered, white/10 for open). Both blocks degrade
 * gracefully: before the first score event the numeral is an em-dash, and
 * when the checklist hasn't arrived (coverageTotal 0/undefined) the whole
 * progress block stays hidden rather than rendering a meaningless bar.
 *
 * `score` is typed loosely ({ value, tier }) so both the live CaseScore
 * wire shape and the leaner history shape are accepted.
 */
export function SidebarScore({
  score,
  callActive,
  coverage,
  coverageTotal,
}: {
  score?: { value: number; tier: string };
  callActive: boolean;
  coverage?: number;
  coverageTotal?: number;
}) {
  const showScore = Boolean(score) || callActive;
  const total = coverageTotal ?? 0;
  const showProgress = total > 0;
  if (!showScore && !showProgress) return null;

  const covered = Math.max(0, Math.min(total, coverage ?? 0));

  return (
    <section className="border-b border-white/10 px-5 py-4">
      {showScore && (
        <div>
          <div className="flex items-center">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
              Case score
            </span>
            <AudioWaveform className="ml-auto h-3.5 w-3.5 text-gold-500" />
          </div>
          <div className="mt-1 flex items-baseline gap-1">
            {score ? (
              <>
                <span className="font-display text-[26px] leading-none text-zinc-100">
                  {Math.round(score.value)}
                </span>
                <span className="text-sm text-zinc-500">/ 100</span>
                {score.tier && (
                  <span className="ml-auto text-[10px] font-semibold uppercase tracking-[0.14em] text-gold-400">
                    {score.tier}
                  </span>
                )}
              </>
            ) : (
              <span className="font-display text-[26px] leading-none text-zinc-600">—</span>
            )}
          </div>
        </div>
      )}
      {showProgress && (
        <div className={cn(showScore && "mt-3.5")}>
          <div className="flex items-baseline">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
              Intake progress
            </span>
            <span className="ml-auto text-[11px] tabular-nums text-zinc-400">
              {covered} of {total}
            </span>
          </div>
          <div className="mt-1.5 flex gap-1">
            {Array.from({ length: total }, (_, i) => (
              <span
                key={i}
                className={cn(
                  "h-1 flex-1 rounded-full transition-colors duration-300",
                  i < covered ? "bg-gold-500" : "bg-white/10"
                )}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
