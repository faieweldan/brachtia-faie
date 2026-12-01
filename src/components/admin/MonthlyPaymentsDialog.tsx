import BarTrendDialog from "@/components/admin/BarTrendDialog";
import {
  monthlyReceipts,
  RECEIPT_KINDS,
  RECEIPT_LABEL,
  type DashInvoice,
  type DashPayment,
} from "@/lib/dashboard-money";
import { money } from "@/lib/ops-store";

/*
 * One green family for the initial payment - dark for its charges, light for
 * its refundable deposit - orange for rent, as on the rent cards, and blue for
 * additional charges (Dani's mock, 1 Dec 2026).
 */
const COLOR = {
  initial: "var(--brand-deep)",
  deposit: "#6ee7b7",
  rent: "#f59e0b",
  charges: "#4f74b8",
} as const;

/** Cash received each month this year, by what it paid for - the revenue card's "View monthly". */
export default function MonthlyPaymentsDialog({
  invoices,
  payments,
  today,
  onClose,
}: {
  invoices: DashInvoice[];
  payments: DashPayment[];
  today: string;
  onClose: () => void;
}) {
  const r = monthlyReceipts(invoices, payments, today);
  return (
    <BarTrendDialog
      title="Monthly payments · by type"
      description={`Money received in ${r.year}, by the month it was paid. Point at a month for its breakdown.`}
      stats={RECEIPT_KINDS.map((k) => ({ label: RECEIPT_LABEL[k], value: money(r.totals[k]) }))}
      data={r.months.map((m) => ({ ...m, title: `${m.label} ${m.key.slice(0, 4)}` }))}
      bars={RECEIPT_KINDS.map((k) => ({ key: k, label: RECEIPT_LABEL[k], color: COLOR[k] }))}
      stacked
      line={{ key: "total", label: "Total received", color: "var(--brand-deep)" }}
      format={money}
      footnote="This is money received, not revenue: a deposit is shown because it came in, but it is not earned. A deposit applied at checkout and account credit used are left out - that money was counted when it was first paid. Checkout settlements are counted with Additional charges."
      onClose={onClose}
    />
  );
}
