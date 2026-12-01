import { useState } from "react";

import { Dropdown } from "@/components/admin/Dropdown";
import { Panel } from "@/components/admin/ops-ui";
import { bucketLabel, rentDueByMonth, rentDueRange, type DashInvoice } from "@/lib/dashboard-money";
import { money } from "@/lib/ops-store";

const PERIODS = Array.from({ length: 10 }, (_, n) => n + 3);

/**
 * Upcoming scheduled rent due (Dani's mock, 1 Dec 2026): rent invoices by the
 * month they fall due, from any start month, past or future. Months already
 * gone are green, this month on is orange - the colour rent falling due has
 * across the dashboard. The sums are in dashboard-money.ts.
 */
export function RentDueSchedule({
  invoices,
  isLoading,
  today,
}: {
  invoices: DashInvoice[];
  isLoading: boolean;
  today: string;
}) {
  const [start, setStart] = useState(today.slice(0, 7));
  const [period, setPeriod] = useState(6);
  const rows = rentDueByMonth(invoices, start, period, today);
  const peak = Math.max(1, ...rows.map((r) => r.amount));
  const total = rows.reduce((n, r) => n + r.amount, 0);
  const pick = "h-8 rounded-full border border-border bg-card px-3 text-xs";

  return (
    <Panel>
      <h2 className="text-sm font-semibold text-brand-deep">Upcoming scheduled rent due</h2>
      <p className="text-xs text-muted-foreground">
        Rent due by month · choose a past or future start month
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>Start</span>
        <Dropdown
          value={start}
          onChange={(e) => setStart(e.target.value)}
          aria-label="Start month"
          className={pick}
        >
          {rentDueRange(invoices, today).map((m) => (
            <option key={m} value={m}>
              {bucketLabel(m)}
            </option>
          ))}
        </Dropdown>
        <span className="ml-1">Period</span>
        <Dropdown
          value={period}
          onChange={(e) => setPeriod(Number(e.target.value))}
          aria-label="Months shown"
          className={pick}
        >
          {PERIODS.map((n) => (
            <option key={n} value={n}>
              {n} months
            </option>
          ))}
        </Dropdown>
      </div>

      {isLoading ? (
        <p className="mt-4 text-xs text-muted-foreground">Loading…</p>
      ) : (
        <ul className="mt-4 space-y-2.5">
          {rows.map((r) => (
            <li
              key={r.key}
              className="grid grid-cols-[4.5rem_1fr_7.5rem] items-center gap-3 text-xs"
              title={`${r.count} rent invoice${r.count === 1 ? "" : "s"}`}
            >
              <span className="text-muted-foreground">{r.label}</span>
              <span className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
                <span
                  className={`block h-full rounded-full ${r.past ? "bg-brand/60" : "bg-amber-500"}`}
                  style={{
                    width: `${r.amount > 0 ? Math.max(2, Math.round((r.amount / peak) * 100)) : 0}%`,
                  }}
                />
              </span>
              <span className="text-right font-semibold tabular-nums text-brand-deep">
                {money(r.amount)}
              </span>
            </li>
          ))}
          {/* the bars add up to this */}
          <li className="grid grid-cols-[4.5rem_1fr_7.5rem] items-center gap-3 border-t border-border pt-2.5 text-xs">
            <span className="font-semibold text-brand-deep">Total</span>
            <span />
            <span className="text-right font-semibold tabular-nums text-brand-deep">
              {money(total)}
            </span>
          </li>
        </ul>
      )}

      <div className="mt-4 space-y-1.5 border-t border-border pt-3 text-xs text-muted-foreground">
        <p className="flex flex-wrap gap-x-4 gap-y-1">
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-sm bg-brand/60" aria-hidden /> Months already past
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-sm bg-amber-500" aria-hidden /> This month on
          </span>
        </p>
        <p>
          Every rent invoice by the month it falls due - billed or still scheduled, paid or not.
          Rent the contracts schedule, not a forecast of cash; deposits left out.
        </p>
      </div>
    </Panel>
  );
}
