import { lazy, Suspense, useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";

import { Panel } from "@/components/admin/ops-ui";
import { SplitBar } from "@/components/admin/billing-ui";
import {
  DEPOSIT_KINDS,
  DEPOSIT_LABEL,
  depositsHeld,
  overdueRent,
  salesYtd,
  type DashInvoice,
  type DashPayment,
  type DepositLine,
} from "@/lib/dashboard-money";
import { money } from "@/lib/ops-store";

// the chart library loads only when somebody opens the monthly view
const MonthlyPaymentsDialog = lazy(() => import("@/components/admin/MonthlyPaymentsDialog"));

export type RevenueData = {
  invoices: DashInvoice[];
  payments: DashPayment[];
  deposits: DepositLine[];
};

// the overdue bands: amber to red as rent gets later - the Collections colours
const BAND_SHADE = { d30: "bg-amber-400", d60: "bg-orange-500", d61: "bg-rose-700" } as const;

// the deposit types: the brand's greens, named under the bar so colour is never the only key
const DEPOSIT_SHADE = {
  security: "bg-brand-deep",
  utility: "bg-brand",
  access: "bg-emerald-300",
  other: "bg-muted-foreground/40",
} as const;

/**
 * The three money cards at the top of the dashboard (Dani, 1 Dec 2026): sales
 * revenue this year, rent past its due date, and the deposits held. The sums
 * are in dashboard-money.ts; this file only draws them.
 */
export function RevenueCards({
  data,
  isLoading,
  today,
}: {
  data?: RevenueData | undefined;
  isLoading: boolean;
  today: string;
}) {
  const [monthly, setMonthly] = useState(false);
  const invoices = data?.invoices ?? [];
  const payments = data?.payments ?? [];
  const sales = salesYtd(invoices, payments, today);
  const overdue = overdueRent(invoices, payments, today);
  const deposits = depositsHeld(data?.deposits ?? []);
  const figure = (n: number) => (isLoading ? "—" : money(n));

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="Total Sales Revenue YTD" value={figure(sales.invoiced)} tone="text-amber-700">
        <SplitBar
          label="How much of this year's sales is paid"
          parts={[
            { key: "paid", label: "Paid", amount: sales.paid, color: "bg-brand-deep" },
            { key: "unpaid", label: "Unpaid", amount: sales.unpaid, color: "bg-amber-200" },
          ]}
        />
        <p className="mt-3 text-xs text-muted-foreground">Invoiced this year, deposits left out.</p>
        <div className="mt-4 border-t border-border pt-3">
          <button
            type="button"
            onClick={() => setMonthly(true)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
          >
            View monthly payments by type <ArrowUpRight className="size-3.5" />
          </button>
        </div>
      </Card>

      <Card title="Outstanding Rent · Overdue" value={figure(overdue.total)} tone="text-rose-700">
        {overdue.count > 0 ? (
          <>
            <SplitBar
              label="How late the overdue rent is"
              parts={overdue.bands.map((b) => ({ ...b, color: BAND_SHADE[b.key] }))}
            />
            <p className="mt-3 text-xs text-muted-foreground">
              {overdue.count} rent invoice{overdue.count === 1 ? "" : "s"} past the due date, by
              days late.
            </p>
          </>
        ) : (
          <p className="mt-3 text-xs text-muted-foreground">
            {isLoading ? "Loading…" : "No rent is past its due date."}
          </p>
        )}
      </Card>

      <Card title="Refundable Deposits" value={figure(deposits.total)} tone="text-brand-deep">
        <SplitBar
          label="Deposits held, and those at checkout"
          parts={[
            { key: "held", label: "Held", amount: deposits.held, color: "bg-brand-deep" },
            {
              key: "pending",
              label: "Pending checkout",
              amount: deposits.pending,
              color: "bg-amber-500",
            },
          ]}
        />
        <div className="mt-4 border-t border-border pt-3">
          <p className="text-xs font-semibold text-brand-deep">Deposit types · share of total</p>
          <SplitBar
            label="How the deposits are made up"
            amounts={false}
            parts={DEPOSIT_KINDS.filter((k) => k !== "other" || deposits.byKind.other > 0).map(
              (k) => ({
                key: k,
                label: DEPOSIT_LABEL[k].replace(/ deposits?$/i, ""),
                amount: deposits.byKind[k],
                color: DEPOSIT_SHADE[k],
              }),
            )}
          />
        </div>
      </Card>

      {monthly ? (
        <Suspense fallback={null}>
          <MonthlyPaymentsDialog
            invoices={invoices}
            payments={payments}
            today={today}
            onClose={() => setMonthly(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

function Card({
  title,
  value,
  tone,
  children,
}: {
  title: string;
  value: string;
  tone: string;
  children: ReactNode;
}) {
  return (
    <Panel>
      <h2 className="text-sm font-semibold text-brand-deep">{title}</h2>
      <p className={`mt-1 text-3xl font-bold tabular-nums ${tone}`}>{value}</p>
      {children}
    </Panel>
  );
}
