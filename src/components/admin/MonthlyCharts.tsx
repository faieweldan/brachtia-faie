import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";

import { useKeep } from "@/components/admin/dashboard-data";
import { Dropdown } from "@/components/admin/Dropdown";
import { Panel } from "@/components/admin/ops-ui";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { dashboardMoney } from "@/lib/dashboard-money.functions";
import { dashboardOccupancy } from "@/lib/dashboard-occupancy.functions";
import {
  occupancyByMonth,
  PERIODS,
  rate,
  rentAndPayments,
  type Period,
} from "@/lib/dashboard-occupancy";
import { moneyIn } from "@/lib/dashboard-places";
import { money } from "@/lib/ops-store";

/**
 * The dashboard's two monthly charts (Dani, 1 Dec 2026): Occupancy & rental
 * income, and Rent & payments. Both are one TrendCard with different lines;
 * the sums are in dashboard-occupancy.ts.
 */
export default function MonthlyCharts({ today, property }: { today: string; property: string }) {
  // the same request as the money cards above - read once, shared
  const cash = useQuery({
    queryKey: ["admin", "dashboard-money"],
    queryFn: () => dashboardMoney(),
  });
  const occ = useQuery({
    queryKey: ["admin", "dashboard-occupancy"],
    queryFn: () => dashboardOccupancy(),
  });
  const keep = useKeep(property);
  const [period, setPeriod] = useState<Period>("year");
  const year = today.slice(0, 4);

  if (occ.isError || cash.isError)
    return (
      <Panel>
        <p className="flex items-center gap-2 text-sm text-rose-700">
          <AlertCircle className="size-4" /> The monthly charts could not be loaded.
          <button
            type="button"
            onClick={() => (occ.isError ? occ.refetch() : cash.refetch())}
            className="font-medium underline"
          >
            Try again
          </button>
        </p>
      </Panel>
    );

  const loading = occ.isLoading || cash.isLoading;
  const stays = (occ.data?.stays ?? []).filter(keep);
  const occupancy = occupancyByMonth((occ.data?.rooms ?? []).filter(keep), stays, today);
  const paid = cash.data ? moneyIn(cash.data, keep) : null;
  const rent = rentAndPayments(stays, paid?.invoices ?? [], paid?.payments ?? [], today, period);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <TrendCard
        title="Occupancy & rental income"
        description="How many spaces are occupied, and the rent they bring in."
        aside="Spaces (left) · Rent (right)"
        loading={loading}
        data={occupancy}
        initial={["occupied", "rent"]}
        lines={[
          { key: "max", label: "Max spaces", color: "#9bbab0", dashed: true },
          { key: "ready", label: "Spaces ready for use", color: "#357f65" },
          { key: "occupied", label: "Occupied spaces", color: "#ed9b23" },
          { key: "rent", label: "Rent for the month", color: "#6f8dbd", money: true, right: true },
        ]}
        extra={(m) => `Occupancy rate: ${rate(Number(m["occupied"]), Number(m["ready"]))}`}
        footnote="Spaces are counted on the month's last day (today for this month). Max spaces: every bed, a twin room as two. Ready: as rooms are let now - a twin let whole to one person is one space. Occupancy rate = occupied ÷ ready. Rent for the month: the rent for the days residents were in their rooms."
      />
      <TrendCard
        title="Rent & payments"
        description="Monthly rental income against rent billed and paid."
        action={
          <Dropdown
            value={period}
            onChange={(e) => setPeriod(e.target.value as Period)}
            aria-label="Months shown"
            className="h-8 rounded-full border border-border bg-card px-3 text-xs"
          >
            {PERIODS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label(year)}
              </option>
            ))}
          </Dropdown>
        }
        loading={loading}
        data={rent}
        initial={["billed", "paid"]}
        lines={[
          { key: "rent", label: "Rent for the month", color: "#0e7653", money: true },
          { key: "confirmed", label: "Confirmed rent", color: "#648ac0", money: true },
          { key: "billed", label: "Rent billed", color: "#ec9b27", money: true },
          { key: "paid", label: "Rent paid", color: "#b66b9b", money: true },
        ]}
        extra={(m, on) =>
          on.has("billed") && on.has("paid")
            ? `Collection rate: ${rate(Number(m["paid"]), Number(m["billed"]))}`
            : null
        }
        footnote="Click a label to show or hide its line. Rent for the month is rent for the days residents lived in their rooms; confirmed rent is what their contracts give the month, an early leaver to the contract's end. Rent billed is rental invoices due that month; rent paid is what came in on those same invoices. Rent paid ahead on the initial payment is in neither."
      />
    </div>
  );
}

type LineDef = {
  key: string;
  label: string;
  color: string;
  /** a money line - else a count of spaces */
  money?: boolean;
  /** drawn against the right-hand scale */
  right?: boolean;
  dashed?: boolean;
};

type Row = { key: string; label: string; title: string } & Record<string, number | string>;

/**
 * A monthly line chart whose labels switch lines on and off - at least one
 * stays on. A money line on the right reads against its own scale.
 */
function TrendCard({
  title,
  description,
  aside,
  action,
  loading,
  data,
  lines,
  initial,
  extra,
  footnote,
}: {
  title: string;
  description: string;
  aside?: string;
  action?: ReactNode;
  loading: boolean;
  data: Row[];
  lines: LineDef[];
  initial: string[];
  extra: (month: Row, on: Set<string>) => string | null;
  footnote: string;
}) {
  const [on, setOn] = useState(() => new Set(initial));
  const shown = lines.filter((l) => on.has(l.key));
  const config = Object.fromEntries(
    lines.map((l) => [l.key, { label: l.label, color: l.color }]),
  ) satisfies ChartConfig;
  const toggle = (key: string) =>
    setOn((prev) => {
      const next = new Set(prev);
      if (next.has(key) && next.size > 1) next.delete(key);
      else next.add(key);
      return next;
    });
  const k = (v: number) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v));

  return (
    <Panel className="flex flex-col">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-brand-deep">{title}</h2>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        {action ??
          (aside ? (
            <p className="whitespace-nowrap text-xs text-muted-foreground">{aside}</p>
          ) : null)}
      </div>

      <div className="mt-4 flex flex-wrap gap-1.5" role="group" aria-label="Lines shown">
        {lines.map((l) => (
          <button
            key={l.key}
            type="button"
            aria-pressed={on.has(l.key)}
            onClick={() => toggle(l.key)}
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 ${
              on.has(l.key)
                ? "border-brand-deep bg-brand-deep text-white"
                : "border-border text-muted-foreground hover:text-foreground"
            }`}
          >
            <span className="size-2 rounded-full" style={{ background: l.color }} aria-hidden />
            {l.label}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="mt-4 h-60 text-xs text-muted-foreground">Loading…</p>
      ) : (
        <ChartContainer config={config} className="mt-4 aspect-auto h-60 w-full">
          <ComposedChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} />
            <YAxis
              yAxisId="left"
              hide={!shown.some((l) => !l.right)}
              tickLine={false}
              axisLine={false}
              width={40}
              tickFormatter={k}
            />
            <YAxis
              yAxisId="right"
              orientation="right"
              hide={!shown.some((l) => l.right)}
              tickLine={false}
              axisLine={false}
              width={40}
              tickFormatter={k}
            />
            <ChartTooltip content={<MonthTip lines={shown} on={on} extra={extra} />} />
            {shown.map((l) => (
              <Line
                key={l.key}
                yAxisId={l.right ? "right" : "left"}
                dataKey={l.key}
                type="linear"
                stroke={l.color}
                strokeWidth={2}
                strokeDasharray={l.dashed ? "5 4" : undefined}
                dot={{ r: 3.5, fill: "white", strokeWidth: 2 }}
                isAnimationActive={false}
              />
            ))}
          </ComposedChart>
        </ChartContainer>
      )}

      <p className="mt-auto pt-4 text-xs leading-relaxed text-muted-foreground">{footnote}</p>
    </Panel>
  );
}

/** The month under the pointer: each line shown, then the rate it makes. */
function MonthTip({
  active,
  payload,
  lines,
  on,
  extra,
}: {
  active?: boolean;
  payload?: { payload: Row }[];
  lines: LineDef[];
  on: Set<string>;
  extra: (month: Row, on: Set<string>) => string | null;
}) {
  const m = payload?.[0]?.payload;
  if (!active || !m) return null;
  const note = extra(m, on);
  return (
    <div className="min-w-52 rounded-xl bg-brand-deep p-3 text-xs text-white shadow-lg">
      <p className="mb-1.5 font-semibold">{m.title}</p>
      {lines.map((l) => (
        <p key={l.key} className="flex justify-between gap-4 py-0.5">
          <span className="text-white/80">{l.label}</span>
          <span className="font-semibold tabular-nums">
            {l.money ? money(Number(m[l.key])) : `${m[l.key]} spaces`}
          </span>
        </p>
      ))}
      {note ? (
        <p className="mt-1.5 rounded-lg bg-white/10 px-2 py-1.5 font-semibold">{note}</p>
      ) : null}
    </div>
  );
}
