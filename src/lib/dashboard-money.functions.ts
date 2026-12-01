import { createServerFn } from "@tanstack/react-start";

import type { DashInvoice, DashPayment, DepositLine } from "@/lib/dashboard-money";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The figures behind the dashboard's money cards. The server only reads; the
 * sums are in dashboard-money.ts, where they are tested.
 *
 * Invoices and payments - every invoice still standing (not void, cancelled or
 * a draft), with its deposit lines added up, and every payment. Sales revenue,
 * overdue rent and the monthly receipts are all worked out from these two
 * lists (1 Dec 2026), and so is the rent due by month: a scheduled invoice is
 * the same row once billed, so nothing is counted twice. Each row carries its
 * resident, tenancy and booking, for the Property filter (dashboard-places.ts).
 *
 * Deposits held - refundable lines on invoices paid in full, for residents
 * still with us: not Inactive, and no checkout statement settled (settling it
 * is when deposits are applied and refunded - it makes an invoice only when the
 * resident owes). A resident whose statement is started but not signed is
 * Pending. A deposit Update Tenancy moved to account credit is taken off.
 */
export const dashboardMoney = createServerFn({ method: "GET" }).handler(
  async (): Promise<{
    deposits: DepositLine[];
    invoices: DashInvoice[];
    payments: DashPayment[];
  }> => {
    // admin only: the session is checked on the server before the database is read
    const { adminDb } = await import("@/lib/admin-session.server");
    const sb = await adminDb();
    const { dueDateOf, isDeposit } = await import("@/lib/resident-billing.functions");
    const { readStatement } = await import("@/lib/checkout.server");
    const { reclassifiedDepositsFor } = await import("@/lib/account-credit.server");
    // rent whose billing day has come is billed first, as Collections does, so
    // the overdue card and Collections count the same invoices
    await (await import("@/lib/invoices")).billDueInvoices(sb);

    // every page - one query stops at 1,000 rows (all-rows.ts)
    const { allRows } = await import("@/lib/all-rows");
    const [invoiceRows, paymentRows, itemRows] = await Promise.all([
      allRows(() =>
        sb
          .from("invoices")
          .select(
            "id, resident_id, tenancy_id, enquiry_id, invoice_type, status, total, invoice_date, payment_terms",
          )
          .not("status", "in", "(void,cancelled,draft)")
          .order("id"),
      ),
      allRows(() => sb.from("payments").select("id, invoice_id, amount, paid_on, method").order("id")),
      // only the lines that can be a deposit - read whole, not by a long list of invoice ids
      allRows(() =>
        sb
          .from("invoice_items")
          .select("id, invoice_id, label, kind, amount, quantity")
          .or("kind.eq.refundable,kind.ilike.*deposit*,label.ilike.*deposit*")
          .order("id"),
      ),
    ]);
    const all = invoiceRows as any[];
    // its links, for the Property filter - only those it has
    const keys = (i: any) => ({
      ...(i.resident_id ? { residentId: String(i.resident_id) } : {}),
      ...(i.tenancy_id ? { tenancyId: String(i.tenancy_id) } : {}),
      ...(i.enquiry_id ? { enquiryId: String(i.enquiry_id) } : {}),
    });

    /* ---- deposit lines, by invoice ---- */
    const linesOf = new Map<string, any[]>();
    for (const it of itemRows as any[]) linesOf.set(it.invoice_id, [...(linesOf.get(it.invoice_id) ?? []), it]);
    // the Type column says a line comes back; the name only for old untyped lines (as in the Payments tab)
    const depositLines = (invoiceId: string) => {
      const lines = linesOf.get(invoiceId) ?? [];
      const typed = lines.filter((l) => l.kind === "refundable");
      return (typed.length ? typed : lines.filter((x) => isDeposit(String(x.kind ?? ""), String(x.label ?? "")))).map(
        (l) => ({ label: String(l.label ?? ""), amount: Number(l.amount) * (Number(l.quantity) || 1) }),
      );
    };

    /* ---- invoices and payments ---- */
    const invoices: DashInvoice[] = all.map((i) => ({
      id: String(i.id),
      type: String(i.invoice_type ?? ""),
      scheduled: i.status === "scheduled",
      date: String(i.invoice_date ?? ""),
      dueDate: dueDateOf(i),
      total: Number(i.total) || 0,
      deposit: depositLines(i.id).reduce((n, l) => n + l.amount, 0),
      ...keys(i),
    }));
    const payments: DashPayment[] = (paymentRows as any[]).map((p) => ({
      invoiceId: String(p.invoice_id),
      amount: Number(p.amount) || 0,
      paidOn: String(p.paid_on ?? "").slice(0, 10),
      method: String(p.method ?? ""),
    }));

    /* ---- deposits ---- */
    const holders = [
      ...new Set(
        all
          .filter((i) => i.invoice_type !== "rental" && i.resident_id)
          .map((i) => String(i.resident_id)),
      ),
    ];
    if (!holders.length) return { deposits: [], invoices, payments };
    const { data: people } = await sb.from("residents").select("id, status").in("id", holders);
    const stillHere = ((people ?? []) as any[])
      .filter((p) => p.status !== "Inactive")
      .map((p) => String(p.id));
    // only a resident with a checkout folder can have a statement - one
    // listing instead of a download per resident (live caps calls per request)
    const { data: folders } = await sb.storage.from("resident-documents").list("checkout", { limit: 10000 });
    const checkedOut = new Set(((folders ?? []) as any[]).map((f) => String(f.name)));
    const statements = await Promise.all(
      stillHere.filter((id) => checkedOut.has(id)).map(async (id) => [id, await readStatement(sb, id)] as const),
    );
    const settled = new Set(statements.filter(([, s]) => s?.settled).map(([id]) => id));
    // started, not signed: the deposit is about to be applied or paid back
    const pending = new Set(statements.filter(([, s]) => s && !s.settled).map(([id]) => id));
    const keep = new Set(stillHere.filter((id) => !settled.has(id)));

    const paid = new Map<string, number>();
    for (const p of payments) paid.set(p.invoiceId, (paid.get(p.invoiceId) ?? 0) + p.amount);
    const deposits: DepositLine[] = [];
    for (const i of all) {
      const who = String(i.resident_id ?? "");
      if (i.invoice_type === "rental" || i.status === "scheduled" || !keep.has(who)) continue;
      if ((paid.get(String(i.id)) ?? 0) < Number(i.total) - 0.005) continue;
      for (const l of depositLines(i.id)) deposits.push({ ...l, pending: pending.has(who), residentId: who });
    }
    // a deposit lowered by Update Tenancy became account credit: held no more
    for (const r of await reclassifiedDepositsFor(sb, [...keep])) {
      const who = String(r.residentId ?? "");
      deposits.push({
        label: String(r.depositLabel ?? "Deposit"),
        amount: -Number(r.amount),
        pending: pending.has(who),
        residentId: who,
      });
    }

    return { deposits, invoices, payments };
  },
);
