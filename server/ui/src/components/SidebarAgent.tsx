import { ChevronRight, User } from "lucide-react";

/**
 * Bottom-of-sidebar agent identity: gold-ringed initials avatar, name,
 * extension. Renders on the ink-950 surface; the trailing chevron is a
 * decorative affordance echoing the mockup. Falls back to a generic
 * "Intake agent" identity (User icon) until the agentInfo event arrives.
 */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function SidebarAgent({
  name,
  extensionId,
}: {
  name?: string;
  extensionId: string;
}) {
  const display = name?.trim() || "Intake agent";
  const mono = name?.trim() ? initials(name) : "";

  return (
    <div className="flex items-center gap-2.5 px-5 py-3.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-gold-500/30 bg-gold-700/40 text-[11px] font-semibold text-gold-300">
        {mono || <User className="h-3.5 w-3.5" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] font-medium text-zinc-100">{display}</span>
        <span className="text-[11px] text-zinc-500">Extension {extensionId}</span>
      </span>
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
    </div>
  );
}
