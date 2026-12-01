import { lazy, Suspense, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ArrowRight, ArrowUpRight } from "lucide-react";

import { SplitBar } from "@/components/admin/billing-ui";
import { useKeep } from "@/components/admin/dashboard-data";
import { Dropdown } from "@/components/admin/Dropdown";
import { Panel, PillToggle } from "@/components/admin/ops-ui";
import { CHECKOUT_TYPE_LABEL, CHECKOUT_TYPES } from "@/lib/checkout-types";
import { addMonths, bucketLabel } from "@/lib/dashboard-money";
import { rate } from "@/lib/dashboard-occupancy";
import {
  activeTenancies,
  endReasons,
  expiryOutcomes,
  expiryTrend,
  funnel,
  funnelMonths,
  funnelTrend,
  FUNNEL_SPANS,
  tenancyMovement,
  type FunnelSpan,
} from "@/lib/dashboard-tenancies";
import { dashboardTenancies } from "@/lib/dashboard-tenancies.functions";

// the chart library loads only when somebody opens a trend
const BarTrendDialog = lazy(() => import("@/components/admin/BarTrendDialog"));

// cancellation and early termination warm, end of tenancy the brand's green (Dani's mock)
const REASON_SHADE = {
  cancellation: "bg-amber-400",
  early_termination: "bg-orange-600",
  end_of_tenancy: "bg-brand-deep",
} as const;

const count = (n: number) => String(n);

/**
 * Bookings & Tenancies on the dashboard (Dani's mock, 1 Dec 2026): active
 * tenancies and why tenancies end, enquiries to check-ins, and what happens to
 * tenancies due to expire. One month picker drives all three; the sums are in
 * dashboard-tenancies.ts.
 */
export default function BookingsTenancies({
  today,
  property,
}: {
  today: string;
  property: string;
}) {
  const q = useQuery({
    queryKey: ["admin", "dashboard-tenancies"],
    queryFn: () => dashboardTenancies(),
  });
  const keep = useKeep(property);
  const now = today.slice(0, 7);
  const [month, setMonth] = useState(now);
  const [span, setSpan] = useState<FunnelSpan>("monthly");
  const [trend, setTrend] = useState<"tenancy" | "funnel" | "expiry" | null>(null);

  if (q.isError)
    return (
      <Panel>
        <p className="flex items-center gap-2 text-sm text-rose-700">
          <AlertCircle className="size-4" /> Bookings and tenancies could not be loaded.
          <button type="button" onClick={() => q.refetch()} className="font-medium underline">
            Try again
          </button>
        </p>
      </Panel>
    );

  const stays = (q.data?.stays ?? []).filter(keep);
  const arrivals = (q.data?.arrivals ?? []).filter(keep);
  const checkouts = (q.data?.checkouts ?? []).filter(keep);
  const enquiries = (q.data?.enquiries ?? []).filter(keep);
  const loading = q.isLoading;
  const figure = (n: number) => (loading ? "—" : count(n));
  const monthName = bucketLabel(month, true);

  const reasons = endReasons(checkouts, month);
  const ended = CHECKOUT_TYPES.reduce((n, t) => n + reasons[t], 0);
  const spanMonths = funnelMonths(month, span);
  const f = funnel(enquiries, arrivals, spanMonths);
  const spanName =
    span === "monthly"
      ? monthName
      : `${bucketLabel(spanMonths[0]!)} – ${bucketLabel(spanMonths.at(-1)!)}`;
  const expiry = expiryOutcomes(stays, month);
  // the year to the picked month, then the year before and the year after
  const months = Array.from({ length: 36 }, (_, n) =>
    addMonths(`${Number(now.slice(0, 4)) - 1}-01`, n),
  );

  return (
    <section className="space-y-3" aria-labelledby="bookings-tenancies">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="bookings-tenancies" className="text-base font-semibold text-brand-deep">
            Bookings & Tenancies
          </h2>
          <p className="text-xs text-muted-foreground">
            Who is staying, who is coming, and how tenancies end.
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Month
          <Dropdown
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            aria-label="Month shown"
            className="h-8 rounded-full border border-border bg-card px-3 text-xs"
          >
            {months.map((m) => (
              <option key={m} value={m}>
                {bucketLabel(m, true)}
              </option>
            ))}
          </Dropdown>
        </label>
      </div>

      <Panel>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-brand-deep">Active tenancies</h3>
            <p className="mt-1 text-3xl font-bold tabular-nums text-brand-deep">
              {figure(activeTenancies(stays, today))}
            </p>
            <p className="text-xs text-muted-foreground">Residents in their room today</p>
          </div>
          <TrendButton onClick={() => setTrend("tenancy")}>View tenancy trend</TrendButton>
        </div>
        <div className="mt-4 border-t border-border pt-3">
          <h3 className="text-xs font-semibold text-brand-deep">Why tenancies end</h3>
          <p className="text-xs text-muted-foreground">Checkouts in {monthName}, by kind</p>
          {ended > 0 ? (
            <SplitBar
              label={`Why tenancies end in ${monthName}`}
              format={count}
              parts={CHECKOUT_TYPES.map((t) => ({
                key: t,
                label: CHECKOUT_TYPE_LABEL[t],
                amount: reasons[t],
                color: REASON_SHADE[t],
              }))}
            />
          ) : (
            <p className="mt-3 text-xs text-muted-foreground">
              {loading ? "Loading…" : `No checkouts recorded in ${monthName}.`}
            </p>
          )}
        </div>
      </Panel>

      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-brand-deep">Enquiries to check-ins</h3>
            <p className="text-xs text-muted-foreground">
              {spanName} · by the month the enquiry came in
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PillToggle label="Period" options={FUNNEL_SPANS} value={span} onChange={setSpan} />
            <TrendButton onClick={() => setTrend("funnel")}>View 12-month trend</TrendButton>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-2">
          <Stage value={figure(f.enquiries)} label="Enquiries" />
          <Step pct={rate(f.booked, f.enquiries)} label="to booking" />
          <Stage value={figure(f.booked)} label="Booking fee paid" />
          <Step pct={rate(f.checkedIn, f.booked)} label="to check-in" />
          <Stage value={figure(f.checkedIn)} label="Checked in" />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Each percentage is of the stage before it.
        </p>

        <div className="mt-4 border-t border-border pt-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold text-brand-deep">Tenancy expiry outcomes</h3>
              <p className="text-xs text-muted-foreground">
                Tenancies due to end in {monthName} - apart from the enquiries above
              </p>
            </div>
            <TrendButton onClick={() => setTrend("expiry")}>View monthly trend</TrendButton>
          </div>
          <div className="mt-3 grid grid-cols-[1fr_auto_3fr] items-center gap-2">
            <Stage value={figure(expiry.expiring)} label="Expiring" />
            <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
            <div className="grid grid-cols-3 gap-1.5">
              <Stage value={figure(expiry.renewed)} label="Renewed" tone="text-brand-deep" />
              <Stage
                value={figure(expiry.checkout)}
                label="Checkout confirmed"
                tone="text-orange-700"
              />
              <Stage
                value={figure(expiry.pending)}
                label="Pending decision"
                tone="text-amber-700"
              />
            </div>
          </div>
        </div>
      </Panel>

      {trend ? (
        <Suspense fallback={null}>
          <Trend
            which={trend}
            data={q.data ? { stays, arrivals, enquiries } : null}
            month={month}
            onClose={() => setTrend(null)}
          />
        </Suspense>
      ) : null}
    </section>
  );
}

/** The three trend popups - one dialog, different series. */
function Trend({
  which,
  data,
  month,
  onClose,
}: {
  which: "tenancy" | "funnel" | "expiry";
  data: {
    stays: Parameters<typeof tenancyMovement>[0];
    arrivals: Parameters<typeof tenancyMovement>[1];
    enquiries: Parameters<typeof funnel>[0];
  } | null;
  month: string;
  onClose: () => void;
}) {
  if (!data) return null;
  const { stays, arrivals, enquiries } = data;
  const sum = <T,>(rows: T[], k: (r: T) => number) => rows.reduce((n, r) => n + k(r), 0);

  if (which === "tenancy") {
    const rows = tenancyMovement(stays, arrivals, month);
    const net = sum(rows, (r) => r.net);
    const year = month.slice(0, 4);
    return (
      <BarTrendDialog
        title="Tenancy movement & pipeline trend"
        description={`Move-ins, move-outs, scheduled check-ins, expiries and renewals, January to ${bucketLabel(month, true)}. Point at a month for its figures.`}
        stats={[
          { label: `Net resident movement · ${year} YTD`, value: `${net > 0 ? "+" : ""}${net}` },
          {
            label: `Renewal rate · ${year} YTD`,
            value: rate(
              sum(rows, (r) => r.renewed),
              sum(rows, (r) => r.expiring),
            ),
          },
          {
            label: `Scheduled check-ins · ${year} YTD`,
            value: count(sum(rows, (r) => r.scheduled)),
          },
        ]}
        data={rows}
        bars={[
          { key: "expiring", label: "Expiring", color: "#d67818" },
          { key: "renewed", label: "Renewed", color: "#0c6449" },
          { key: "scheduled", label: "Scheduled check-ins", color: "#70b9a0" },
          { key: "moveIns", label: "Actual move-ins", color: "#1fa174" },
          { key: "moveOuts", label: "Actual move-outs", color: "#ba4945" },
        ]}
        line={{ key: "net", label: "Net movement", color: "#667c72" }}
        lineOnRight
        format={count}
        note={(r) => `Renewal rate: ${rate(Number(r["renewed"]), Number(r["expiring"]))}`}
        footnote="Expiring and Renewed: tenancies whose contract was due to end that month, and those renewed or extended in Update Tenancy. Scheduled check-ins: tenancies starting that month. Actual move-ins: check-ins marked Completed (a migrated resident: their start date). Actual move-outs: the move-out date. Net movement = move-ins less move-outs."
        onClose={onClose}
      />
    );
  }

  if (which === "funnel") {
    const rows = funnelTrend(enquiries, arrivals, month);
    const t = {
      enquiries: sum(rows, (r) => r.enquiries),
      booked: sum(rows, (r) => r.booked),
      checkedIn: sum(rows, (r) => r.checkedIn),
    };
    return (
      <BarTrendDialog
        title="Enquiries to check-ins · 12-month trend"
        description={`Each month's enquiries, and how many of them paid the booking fee and checked in - ${bucketLabel(rows[0]!.key)} to ${bucketLabel(month)}.`}
        stats={[
          { label: "Enquiries · 12 months", value: count(t.enquiries) },
          { label: "Enquiry → booking", value: rate(t.booked, t.enquiries) },
          { label: "Booking → check-in", value: rate(t.checkedIn, t.booked) },
        ]}
        data={rows}
        bars={[
          { key: "enquiries", label: "Enquiries", color: "#a9dcca" },
          { key: "booked", label: "Booking fee paid", color: "#0d7958" },
          { key: "checkedIn", label: "Checked in", color: "#e49b2b" },
        ]}
        format={count}
        note={(r) =>
          `To booking ${rate(Number(r["booked"]), Number(r["enquiries"]))} · to check-in ${rate(Number(r["checkedIn"]), Number(r["booked"]))}`
        }
        footnote="A cohort: each month counts the enquiries made in it, then how many of those same enquiries paid the booking fee and checked in - whenever that happened. A recent month's numbers can still grow. Enquiries closed as a duplicate are left out."
        onClose={onClose}
      />
    );
  }

  const rows = expiryTrend(stays, month);
  const latest = rows.at(-1)!;
  return (
    <BarTrendDialog
      title="Tenancy expiry outcomes · monthly trend"
      description="Tenancies due to end each month, split into renewed, checkout confirmed and pending decision."
      stats={[
        { label: `Expiring · ${latest.title}`, value: count(latest.expiring) },
        { label: `Renewed · ${latest.title}`, value: count(latest.renewed) },
        { label: `Renewal rate · ${latest.title}`, value: rate(latest.renewed, latest.expiring) },
      ]}
      data={rows}
      bars={[
        { key: "renewed", label: "Renewed", color: "#0e7855" },
        { key: "checkout", label: "Checkout confirmed", color: "#d97727" },
        { key: "pending", label: "Pending decision", color: "#e7c45a" },
      ]}
      stacked
      line={{ key: "expiring", label: "Total expiring", color: "#426457" }}
      format={count}
      note={(r) => `Renewal rate: ${rate(Number(r["renewed"]), Number(r["expiring"]))}`}
      footnote="Each month is its own cohort: the tenancies whose contract was due to end that month (before any renewal moved it). Renewed: renewed or extended in Update Tenancy. Checkout confirmed: a checkout statement started, or a leaving or move-out date set. The three add up to the tenancies expiring."
      onClose={onClose}
    />
  );
}

function TrendButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold text-brand hover:underline"
    >
      {children} <ArrowUpRight className="size-3.5" />
    </button>
  );
}

function Stage({
  value,
  label,
  tone = "text-brand-deep",
}: {
  value: string;
  label: string;
  tone?: string;
}) {
  return (
    <div className="rounded-xl bg-muted px-2 py-2.5 text-center">
      <p className={`text-xl font-bold tabular-nums ${tone}`}>{value}</p>
      <p className="text-[11px] leading-tight text-muted-foreground">{label}</p>
    </div>
  );
}

function Step({ pct, label }: { pct: string; label: string }) {
  return (
    <div className="flex flex-col items-center text-center">
      <span className="text-xs font-semibold tabular-nums text-brand-deep">{pct}</span>
      <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
      <span className="text-[10px] text-muted-foreground">{label}</span>
    </div>
  );
}
