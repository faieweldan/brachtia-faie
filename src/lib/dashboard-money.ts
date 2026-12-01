import { CREDIT_METHOD, DEPOSIT_APPLIED_METHOD } from "@/lib/payment-methods";
import { paymentStateOf } from "@/lib/payment-status";
import type { PlaceKeys } from "@/lib/dashboard-places";

/**
 * The dashboard's money (12 Oct 2026): the deposits the company holds now, and
 * the rent falling due month by month. The sums live here,
 * apart from the database, so they are tested on their own and the screen and
 * the server cannot add up differently.
 */

/* ------------------------------------------------------------- Deposits */

export type DepositKind = "security" | "utility" | "access" | "other";

export const DEPOSIT_KINDS: DepositKind[] = ["security", "utility", "access", "other"];

export const DEPOSIT_LABEL: Record<DepositKind, string> = {
  security: "Security deposit",
  utility: "Utility deposit",
  access: "Access card deposit",
  other: "Other deposits",
};

/**
 * Which deposit a refundable line is. The data model types a line only as
 * "refundable" - it has no deposit category - so the line's name is read.
 */
export function depositKind(label: string): DepositKind {
  if (/security/i.test(label)) return "security";
  if (/utilit/i.test(label)) return "utility";
  if (/access|card/i.test(label)) return "access";
  return "other";
}

/**
 * A deposit held (positive) or one taken off again (negative: moved to account
 * credit). `pending`: the resident's checkout statement is started but not
 * signed yet, so the deposit is about to be applied or paid back (1 Dec 2026).
 */
/** A refundable line, with the resident who paid it (for the Property filter). */
export type DepositLine = PlaceKeys & { label: string; amount: number; pending?: boolean };

const r2 = (n: number) => Math.round(n * 100) / 100;

export function depositsHeld(lines: DepositLine[]) {
  const byKind: Record<DepositKind, number> = { security: 0, utility: 0, access: 0, other: 0 };
  for (const l of lines) byKind[depositKind(l.label)] += l.amount;
  for (const k of DEPOSIT_KINDS) byKind[k] = Math.max(0, r2(byKind[k]));
  // the total is the sum of the parts shown, so the two always agree
  const total = r2(DEPOSIT_KINDS.reduce((n, k) => n + byKind[k], 0));
  // held + pending is the same total, so the two bars on the card agree too
  const pending = Math.min(total, Math.max(0, r2(lines.filter((l) => l.pending).reduce((n, l) => n + l.amount, 0))));
  return { byKind, total, pending, held: r2(total - pending) };
}

/* ------------------------------------------- Revenue, overdue, receipts */

/**
 * One invoice as the dashboard reads it (1 Dec 2026). `deposit` is its
 * refundable lines - money held, not earned, so it is never revenue.
 */
export type DashInvoice = PlaceKeys & {
  id: string;
  /** initial | rental | charge | checkout */
  type: string;
  /** planned rent, not billed yet: nobody owes it */
  scheduled: boolean;
  /** the invoice date */
  date: string;
  /** dueDateOf - the invoice date plus its NET days */
  dueDate: string;
  total: number;
  deposit: number;
};

export type DashPayment = { invoiceId: string; amount: number; paidOn: string; method: string };

/** What has been paid on each invoice - every method, as Collections counts it. */
export function paidByInvoice(payments: DashPayment[]) {
  const paid = new Map<string, number>();
  for (const p of payments) paid.set(p.invoiceId, r2((paid.get(p.invoiceId) ?? 0) + p.amount));
  return paid;
}

/** The part of an invoice that is earned: everything but its deposits. */
const earned = (i: DashInvoice) => Math.max(0, r2(i.total - i.deposit));

/**
 * Sales revenue this calendar year (Dani, 1 Dec 2026): every invoice issued
 * this year - initial, rent, additional charges and checkout settlement - less
 * its deposits. Paid is what has come in on those same invoices. A payment
 * pays the charges first and the deposit last, the same rule Deposits held
 * uses (a deposit is held only once its invoice is paid in full).
 */
export function salesYtd(invoices: DashInvoice[], payments: DashPayment[], today: string) {
  const year = today.slice(0, 4);
  const paid = paidByInvoice(payments);
  let invoiced = 0;
  let got = 0;
  for (const i of invoices) {
    if (i.scheduled || !i.date.startsWith(year)) continue;
    invoiced += earned(i);
    got += Math.min(earned(i), Math.max(0, paid.get(i.id) ?? 0));
  }
  return { year, invoiced: r2(invoiced), paid: r2(got), unpaid: r2(invoiced - got) };
}

/** How late overdue rent is - the bands on the Outstanding Rent card. */
export const OVERDUE_BANDS = [
  { key: "d30", label: "1–30 days", upTo: 30 },
  { key: "d60", label: "31–60 days", upTo: 60 },
  { key: "d61", label: "61+ days", upTo: Infinity },
] as const;

export type OverdueBand = (typeof OVERDUE_BANDS)[number]["key"];

/**
 * Rent still owed after its due date, by how late it is. "Past Due" is
 * Collections' own rule (paymentStateOf), so the two pages never disagree.
 */
export function overdueRent(invoices: DashInvoice[], payments: DashPayment[], today: string) {
  const paid = paidByInvoice(payments);
  const bands = OVERDUE_BANDS.map((b) => ({ key: b.key as OverdueBand, label: b.label, amount: 0, count: 0 }));
  for (const i of invoices) {
    if (i.type !== "rental") continue;
    const got = paid.get(i.id) ?? 0;
    const outstanding = Math.max(0, r2(i.total - got));
    const state = paymentStateOf({ scheduled: i.scheduled, outstanding, dueDate: i.dueDate, paid: got }, today);
    if (state.status !== "Past Due") continue;
    const band = bands[OVERDUE_BANDS.findIndex((b) => state.daysOverdue <= b.upTo)]!;
    band.amount = r2(band.amount + outstanding);
    band.count += 1;
  }
  return {
    total: r2(bands.reduce((n, b) => n + b.amount, 0)),
    count: bands.reduce((n, b) => n + b.count, 0),
    bands,
  };
}

/** The four kinds of money received, in the order the chart stacks them. */
export const RECEIPT_KINDS = ["initial", "deposit", "rent", "charges"] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

export const RECEIPT_LABEL: Record<ReceiptKind, string> = {
  initial: "Initial payment · charges",
  deposit: "Initial payment · refundable deposit",
  rent: "Rental payments",
  charges: "Additional charges",
};

/**
 * Money moved, not money received: a deposit applied at checkout, and account
 * credit used on an invoice. Each was cash once already, when it was first
 * paid, so the monthly chart leaves them out. The revenue card counts them as
 * paid - the invoice is settled.
 */
export const isCashReceipt = (method: string) => method !== CREDIT_METHOD && method !== DEPOSIT_APPLIED_METHOD;

/**
 * Cash received this year, by the month it was paid, split by what it paid
 * for (Dani, 1 Dec 2026). Each invoice's payments, oldest first, fill its
 * charges before its deposit - the rule salesYtd uses. A checkout settlement
 * is counted with Additional charges: it is the deductions a resident owes.
 */
export function monthlyReceipts(invoices: DashInvoice[], payments: DashPayment[], today: string) {
  const year = today.slice(0, 4);
  const months = Array.from({ length: Number(today.slice(5, 7)) }, (_, n) => {
    const key = `${year}-${String(n + 1).padStart(2, "0")}`;
    return { key, label: bucketLabel(key).split(" ")[0]!, initial: 0, deposit: 0, rent: 0, charges: 0, total: 0 };
  });
  const byKey = new Map(months.map((m) => [m.key, m]));
  const byInvoice = new Map(invoices.map((i) => [i.id, i]));
  const kindOf = (type: string): ReceiptKind => (type === "initial" ? "initial" : type === "rental" ? "rent" : "charges");

  const filled = new Map<string, number>();
  const ordered = [...payments].sort((a, b) => a.paidOn.localeCompare(b.paidOn));
  for (const p of ordered) {
    const inv = byInvoice.get(p.invoiceId);
    if (!inv) continue;
    const before = filled.get(inv.id) ?? 0;
    filled.set(inv.id, before + p.amount);
    const month = byKey.get(p.paidOn.slice(0, 7));
    if (!month || !isCashReceipt(p.method)) continue;
    // the charges are paid first; only what goes past them is the deposit
    const toCharges = Math.max(0, Math.min(p.amount, earned(inv) - before));
    const toDeposit = Math.max(0, Math.min(p.amount - toCharges, inv.deposit - Math.max(0, before - earned(inv))));
    month[kindOf(inv.type)] = r2(month[kindOf(inv.type)] + p.amount - toDeposit);
    month.deposit = r2(month.deposit + toDeposit);
    month.total = r2(month.total + p.amount);
  }
  const totals = Object.fromEntries(
    RECEIPT_KINDS.map((k) => [k, r2(months.reduce((n, m) => n + m[k], 0))]),
  ) as Record<ReceiptKind, number>;
  return { year, months, totals, total: r2(months.reduce((n, m) => n + m.total, 0)) };
}

/* ----------------------------------------------------------------- Rent */

/** "Nov 2026", or "November 2026". */
export function bucketLabel(key: string, long = false) {
  const [y, m] = key.split("-");
  return new Date(`${y}-${m}-01T00:00:00Z`).toLocaleDateString("en-MY", {
    month: long ? "long" : "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** "2026-11" moved by n months. */
export function addMonths(key: string, n: number) {
  const [y, m] = key.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/**
 * Upcoming scheduled rent due (Dani's mock, 1 Dec 2026): every rental invoice,
 * billed or still scheduled, added up by the month it falls due (dueDateOf),
 * for `count` months from `start`. Paid or not - it is rent the contracts
 * schedule, not a cash forecast. A month before this one is `past`.
 */
export function rentDueByMonth(invoices: DashInvoice[], start: string, count: number, today: string) {
  const now = today.slice(0, 7);
  const rental = invoices.filter((i) => i.type === "rental" && i.dueDate);
  return Array.from({ length: count }, (_, n) => {
    const key = addMonths(start, n);
    const due = rental.filter((i) => i.dueDate.slice(0, 7) === key);
    return {
      key,
      label: bucketLabel(key),
      amount: r2(due.reduce((s, i) => s + i.total, 0)),
      count: due.length,
      past: key < now,
    };
  });
}

/** The months a start can be picked from: the first rental invoice's due month to the last's. */
export function rentDueRange(invoices: DashInvoice[], today: string) {
  const months = invoices.filter((i) => i.type === "rental" && i.dueDate).map((i) => i.dueDate.slice(0, 7));
  const now = today.slice(0, 7);
  const first = months.reduce((a, b) => (b < a ? b : a), now);
  const last = months.reduce((a, b) => (b > a ? b : a), now);
  const out: string[] = [];
  for (let k = first; k <= last; k = addMonths(k, 1)) out.push(k);
  return out;
}
