import type { ReactNode } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";

import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type TrendRow = { key: string; label: string; title: string } & Record<string, unknown>;

export type TrendSeries = { key: string; label: string; color: string };

/**
 * The dashboard's "View trend" popups (1 Dec 2026): a few totals, then a bar per
 * month - stacked when the bars make up a whole, side by side when they don't -
 * and one line. Point at a month for its figures. Every popup is this one; only
 * the series differ.
 */
export default function BarTrendDialog({
  title,
  description,
  stats,
  data,
  bars,
  stacked = false,
  line,
  lineOnRight = false,
  format,
  note,
  footnote,
  onClose,
}: {
  title: string;
  description: string;
  stats: { label: string; value: string }[];
  data: TrendRow[];
  bars: TrendSeries[];
  /** the bars add up to a whole (one bar per month), else side by side */
  stacked?: boolean;
  line?: TrendSeries;
  /** the line reads against its own scale on the right - it can go below zero */
  lineOnRight?: boolean;
  format: (n: number) => string;
  /** a line under the month's figures, e.g. a rate */
  note?: (row: TrendRow) => string | null;
  footnote: ReactNode;
  onClose: () => void;
}) {
  const config = Object.fromEntries(
    [...bars, ...(line ? [line] : [])].map((s) => [s.key, { label: s.label, color: s.color }]),
  ) satisfies ChartConfig;
  // the right scale's reach, the same both ways from zero
  const reach = Math.max(1, ...data.map((r) => Math.abs(Number(line ? r[line.key] : 0) || 0)));
  const short = (v: number) => (Math.abs(v) >= 1000 ? `${Math.round(v / 1000)}k` : String(v));

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="admin-ui max-h-[90vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-brand-deep">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div
          className={`grid gap-3 ${stats.length === 4 ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-3"}`}
        >
          {stats.map((s) => (
            <div key={s.label} className="rounded-xl bg-muted px-4 py-3">
              <p className="text-xs text-muted-foreground">{s.label}</p>
              <p className="mt-1 text-lg font-semibold tabular-nums text-brand-deep">{s.value}</p>
            </div>
          ))}
        </div>

        <ChartContainer config={config} className="aspect-auto h-72 w-full">
          <ComposedChart data={data} barGap={1} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} />
            <YAxis
              yAxisId="left"
              tickLine={false}
              axisLine={false}
              width={40}
              tickFormatter={short}
              allowDecimals={false}
            />
            {lineOnRight ? (
              <YAxis
                yAxisId="right"
                orientation="right"
                // zero in the middle: the line goes below it as readily as above
                domain={[-reach, reach]}
                ticks={[-reach, 0, reach]}
                tickLine={false}
                axisLine={false}
                width={32}
                allowDecimals={false}
              />
            ) : null}
            {lineOnRight ? <ReferenceLine yAxisId="right" y={0} stroke="var(--border)" /> : null}
            <ChartTooltip
              cursor={{ fillOpacity: 0.4 }}
              content={
                <MonthTip series={[...bars, ...(line ? [line] : [])]} format={format} note={note} />
              }
            />
            {bars.map((b) => (
              <Bar
                key={b.key}
                yAxisId="left"
                dataKey={b.key}
                fill={`var(--color-${b.key})`}
                maxBarSize={stacked ? 56 : 14}
                radius={stacked ? 0 : [3, 3, 0, 0]}
                isAnimationActive={false}
                {...(stacked ? { stackId: "all" } : {})}
              />
            ))}
            {line ? (
              <Line
                yAxisId={lineOnRight ? "right" : "left"}
                dataKey={line.key}
                type="linear"
                stroke={`var(--color-${line.key})`}
                strokeWidth={2}
                strokeDasharray="5 4"
                dot={{ r: 4, fill: "white", strokeWidth: 2 }}
                isAnimationActive={false}
              />
            ) : null}
          </ComposedChart>
        </ChartContainer>

        <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
          {bars.map((b) => (
            <li key={b.key} className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm" style={{ background: b.color }} aria-hidden />
              {b.label}
            </li>
          ))}
          {line ? (
            <li className="flex items-center gap-1.5">
              <span
                className="size-2.5 rounded-full border-2 bg-white"
                style={{ borderColor: line.color }}
                aria-hidden
              />
              {line.label} (line{lineOnRight ? ", right scale" : ""})
            </li>
          ) : null}
        </ul>

        <div className="text-xs leading-relaxed text-muted-foreground">{footnote}</div>
      </DialogContent>
    </Dialog>
  );
}

/** The month under the pointer: each series, then its note. */
function MonthTip({
  active,
  payload,
  series,
  format,
  note,
}: {
  active?: boolean;
  payload?: { payload: TrendRow }[];
  series: TrendSeries[];
  format: (n: number) => string;
  note?: ((row: TrendRow) => string | null) | undefined;
}) {
  const m = payload?.[0]?.payload;
  if (!active || !m) return null;
  const extra = note?.(m);
  return (
    <div className="min-w-56 rounded-xl bg-brand-deep p-3 text-xs text-white shadow-lg">
      <p className="mb-1.5 font-semibold">{m.title}</p>
      {series.map((s) => (
        <p key={s.key} className="flex justify-between gap-4 py-0.5">
          <span className="text-white/80">{s.label}</span>
          <span className="font-semibold tabular-nums">{format(Number(m[s.key]) || 0)}</span>
        </p>
      ))}
      {extra ? (
        <p className="mt-1.5 rounded-lg bg-white/10 px-2 py-1.5 font-semibold">{extra}</p>
      ) : null}
    </div>
  );
}
