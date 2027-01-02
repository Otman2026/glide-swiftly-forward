import { Link } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import { TrendingUp, TrendingDown } from "lucide-react";
import { cn } from "@/lib/utils";

export type StatTone = "success" | "info" | "warning" | "danger" | "muted" | "brand";

const TONE_STYLES: Record<
  StatTone,
  { card: string; icon: string; value: string; ring: string; glow: string }
> = {
  success: {
    card: "bg-gradient-to-br from-success/10 via-success/5 to-transparent border-success/20",
    icon: "bg-success/15 text-success ring-1 ring-success/30",
    value: "text-emerald-700 dark:text-emerald-400",
    ring: "hover:border-success/40",
    glow: "hover:shadow-[0_10px_30px_-10px_var(--success)]",
  },
  info: {
    card: "bg-gradient-to-br from-chart-3/10 via-chart-3/5 to-transparent border-chart-3/20",
    icon: "bg-chart-3/15 text-chart-3 ring-1 ring-chart-3/30",
    value: "text-sky-700 dark:text-sky-400",
    ring: "hover:border-chart-3/40",
    glow: "hover:shadow-[0_10px_30px_-10px_var(--chart-3)]",
  },
  warning: {
    card: "bg-gradient-to-br from-warning/15 via-warning/5 to-transparent border-warning/30",
    icon: "bg-warning/20 text-warning-foreground ring-1 ring-warning/40",
    value: "text-foreground",
    ring: "hover:border-warning/50",
    glow: "hover:shadow-[0_10px_30px_-10px_var(--warning)]",
  },
  danger: {
    card: "bg-gradient-to-br from-destructive/10 via-destructive/5 to-transparent border-destructive/20",
    icon: "bg-destructive/15 text-destructive ring-1 ring-destructive/30",
    value: "text-red-700 dark:text-red-400",
    ring: "hover:border-destructive/40",
    glow: "hover:shadow-[0_10px_30px_-10px_var(--destructive)]",
  },
  brand: {
    card: "bg-gradient-to-br from-accent/10 via-accent/5 to-transparent border-accent/20",
    icon: "bg-accent/15 text-accent ring-1 ring-accent/30",
    value: "text-primary dark:text-orange-300",
    ring: "hover:border-accent/40",
    glow: "hover:shadow-[0_10px_30px_-10px_var(--accent)]",
  },
  muted: {
    card: "bg-card border-border",
    icon: "bg-secondary text-muted-foreground ring-1 ring-border",
    value: "text-foreground",
    ring: "hover:border-primary/30",
    glow: "hover:shadow-elegant",
  },
};

export type StatCardProps = {
  label: string;
  value: string | number;
  icon?: LucideIcon;
  tone?: StatTone;
  hint?: string;
  suffix?: string;
  to?: string;
  trend?: { direction: "up" | "down"; label: string };
};

export function StatCard({
  label,
  value,
  icon: Icon,
  tone = "muted",
  hint,
  suffix,
  to,
  trend,
}: StatCardProps) {
  const s = TONE_STYLES[tone];

  const body = (
    <div
      className={cn(
        "group relative overflow-hidden rounded-2xl border-2 p-5 transition-all duration-300",
        // 3D depth: layered shadows, top light edge, gentle lift + tilt.
        // Presentation only — value, label, hint and link are unchanged.
        "shadow-[inset_0_1px_0_0_rgba(255,255,255,0.55),inset_0_-2px_6px_0_rgba(15,23,42,0.08),0_2px_4px_rgba(15,23,42,0.08),0_12px_24px_-12px_rgba(15,23,42,0.35)]",
        "motion-safe:[transform:perspective(900px)_rotateX(0deg)]",
        "motion-safe:hover:[transform:perspective(900px)_rotateX(2.5deg)_rotateY(-2deg)_translateY(-4px)]",
        "motion-safe:active:[transform:perspective(900px)_translateY(-1px)_scale(0.99)]",
        s.card,
        s.ring,
        s.glow,
      )}
    >
      {/* glossy top sheen for the 3D surface */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-white/35 via-white/10 to-transparent dark:from-white/10 dark:via-white/5"
      />
      {/* decorative corner glow */}
      <div
        className={cn(
          "pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full opacity-40 blur-2xl transition-opacity group-hover:opacity-70",
          s.icon.split(" ")[0], // bg-*/15
        )}
      />

      <div className="relative flex items-start justify-between gap-3">
        {Icon ? (
          <div
            className={cn(
              "flex h-11 w-11 items-center justify-center rounded-xl transition-transform duration-300",
              "shadow-[inset_0_1px_0_0_rgba(255,255,255,0.6),inset_0_-3px_6px_0_rgba(15,23,42,0.15),0_6px_12px_-6px_rgba(15,23,42,0.45)]",
              "motion-safe:group-hover:[transform:translateZ(24px)_scale(1.1)_rotate(-4deg)]",
              s.icon,
            )}
          >
            <Icon className="h-5 w-5" strokeWidth={2.2} />
          </div>
        ) : (
          <div className={cn("h-2 w-10 rounded-full", s.icon.split(" ")[0])} />
        )}
        {trend && (
          <div
            className={cn(
              "flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold",
              trend.direction === "up"
                ? "bg-success/15 text-success"
                : "bg-destructive/15 text-destructive",
            )}
          >
            {trend.direction === "up" ? (
              <TrendingUp className="h-3 w-3" />
            ) : (
              <TrendingDown className="h-3 w-3" />
            )}
            {trend.label}
          </div>
        )}
      </div>

      <div className="relative mt-4">
        <div
          className={cn(
            "break-words text-3xl font-black leading-none tracking-tight [text-shadow:0_1px_0_rgba(255,255,255,0.6),0_3px_8px_rgba(15,23,42,0.18)]",
            s.value,
          )}
        >
          {typeof value === "number" ? value.toLocaleString("en-US") : value}
          {suffix && <span className="mr-1 text-sm font-bold text-muted-foreground">{suffix}</span>}
        </div>
        <div className="mt-2 text-sm font-bold text-foreground/85">{label}</div>
        {hint && <div className="mt-1 text-xs font-medium text-muted-foreground">{hint}</div>}
      </div>
    </div>
  );

  if (to) {
    return (
      <Link
        to={to}
        className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 rounded-2xl"
      >
        {body}
      </Link>
    );
  }
  return body;
}
