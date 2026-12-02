import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { klToday } from "@/lib/kl-date";
import { lineTotal } from "@/lib/invoices";
import { DEPOSIT_APPLIED_METHOD } from "@/lib/payment-methods";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The checkout statement - see checkout.server.ts for what it is and where it
 * is kept. Admin starts it, edits the deductions, and issues it; the resident
 * signs it on their signing link; admin records the refund with its proof.
 */

async function admin(): Promise<any> {
  const { requireAdminSession } = await import("@/lib/admin-session.server");
  await requireAdminSession();
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}
async function db(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}
const toBase64 = (bytes: Uint8Array) => {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const rid = z.object({ residentId: z.string().uuid() });
const lineSchema = z.object({
  id: z.string().max(40),
  label: z.string().max(200),
  amount: z.number().min(0).max(1_000_000),
  source: z.enum(["outstanding", "forfeit", "deduction", "credit"]),
  invoiceNumber: z.string().max(40).optional(),
  photos: z.array(z.string().max(300)).max(6),
});

const typeSchema = z.enum(["cancellation", "early_termination", "end_of_tenancy"]);
type CheckoutType = z.infer<typeof typeSchema>;

/**
 * What the resident's money says now, for the kind of checkout: what is held
 * (deposits - or, for a cancellation, what was paid), every invoice with money
 * still owing, and what the kind of checkout keeps - the same figures as their
 * Payments tab.
 */
async function moneyNow(residentId: string, type?: CheckoutType, leavingOn?: string) {
  const { getResidentBilling } = await import("@/lib/resident-billing.functions");
  const { CANCELLATION_FEE, checkoutTypeFor } = await import("@/lib/checkout.server");
  const b = await getResidentBilling({ data: { residentId } });
  const all = [...b.groups.initial, ...b.groups.rental, ...b.groups.charge, ...b.groups.checkout].filter((i) => !i.scheduled);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const first = b.groups.initial[0]?.doc as { tenancy_start?: string | null; tenancy_end?: string | null } | undefined;
  /*
   * The line between Cancellation and Early termination is moving in (Dani, 6
   * Oct 2026): the check-in date the student chose on their form, or the
   * tenancy start when they never chose one.
   */
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // the check-in appointment, as rescheduled (10 Oct 2026)
  const { checkInFor } = await import("@/lib/checkin.server");
  const booked = await checkInFor(supabaseAdmin as any, residentId);
  const moveIn = booked.on.slice(0, 10) || String(first?.tenancy_start ?? "").slice(0, 10);
  const tenancyEnd = String(first?.tenancy_end ?? "").slice(0, 10);
  // judged on the day they leave, not the day staff open it (Dani, 14 Nov 2026) - today until a leaving date is saved
  const suggested = checkoutTypeFor(moveIn, tenancyEnd, leavingOn);
  const kind = type ?? suggested;
  // the initial payment, paid in full
  const initialPaid = b.groups.initial.length > 0 && b.groups.initial.every((i) => i.outstanding <= 0.005);
  const depositLines = all.flatMap((inv) => {
    const typed = inv.items.filter((i) => i.kind === "refundable");
    const lines = typed.length ? typed : inv.items.filter((i) => /deposit/i.test(i.kind) || /deposit/i.test(i.label));
    return lines.map((i) => ({ label: i.label, amount: r2(lineTotal(i)), invoiceNumber: inv.number }));
  });
  /*
   * Update Tenancy's account credit (agreed 7 Oct 2026): a deposit lowered
   * became credit, so it is held no more - and credit not used yet is the
   * resident's, so it comes back with the deposits.
   */
  {
    const { creditBalance, reclassifiedDeposits } = await import("@/lib/account-credit.server");
    for (const r of await reclassifiedDeposits(supabaseAdmin, residentId))
      depositLines.push({ label: `${r.depositLabel ?? "Deposit"} - to account credit`, amount: -r2(r.amount), invoiceNumber: "" });
    const { balance } = await creditBalance(supabaseAdmin, residentId);
    if (balance > 0.005) depositLines.push({ label: "Account credit not used", amount: r2(balance), invoiceNumber: "" });
  }
  // a cancellation: what was paid on the initial invoice is held, and that invoice is cancelled, not chased
  const deposits =
    kind === "cancellation"
      ? b.groups.initial.filter((i) => i.paid > 0).map((i) => ({ label: `Paid on ${i.number}`, amount: r2(i.paid), invoiceNumber: i.number }))
      : depositLines;
  const outstanding = all
    .filter((i) => i.outstanding > 0 && !(kind === "cancellation" && i.type === "initial"))
    .map((i) => ({
      id: `out-${i.id.slice(0, 8)}`,
      label: `Outstanding on ${i.number}`,
      amount: r2(i.outstanding),
      source: "outstanding" as const,
      invoiceNumber: i.number,
      photos: [] as string[],
    }));
  const forfeit = (id: string, label: string, amount: number) => ({ id: `ff-${id}`, label, amount: r2(amount), source: "forfeit" as const, photos: [] as string[] });
  /*
   * In the agreement's own words - Tenancy Terms and House Rules (Sept 2026),
   * clauses 4 and 5 (Dani, 5 Oct 2026):
   *   4. cancellation before the balance of the Initial Payment is paid: RM150
   *      is non-refundable. Once it is paid: one (1) month's rental + RM150
   *      Administration Fee
   *   5. early termination: forfeiture of the Security and Utility Deposits
   */
  const forfeits =
    kind === "cancellation"
      ? initialPaid
        ? [
            forfeit("rent", "One (1) month's rental", b.monthlyRent),
            forfeit("cancel", "Non-refundable administration charges", CANCELLATION_FEE),
          ].filter((f) => f.amount > 0)
        : [forfeit("cancel", "Non-refundable administration charges", CANCELLATION_FEE)]
      : kind === "early_termination"
        ? // one line each: the deposit paid at move-in and any difference paid since are one deposit (Dani, 5 Oct 2026)
          (["Security", "Utility"] as const)
            .map((name) =>
              forfeit(
                name.toLowerCase(),
                `Forfeiture of ${name} Deposit`,
                depositLines.filter((d) => (name === "Security" ? /security/i : /utilit/i).test(d.label)).reduce((n, d) => n + d.amount, 0),
              ),
            )
            .filter((f) => f.amount > 0)
        : [];
  return { deposits, outstanding, forfeits, initialPaid, suggested, type: kind, moveIn, tenancyEnd };
}

/** Everything the admin card shows. */
const latestStay = async (sb: any, residentId: string) => (await import("@/lib/checkout.server")).latestTenancy(sb, residentId);
const day10 = (v: unknown) => (v ? String(v).slice(0, 10) : null);

/**
 * The day they say they leave, on their tenancy (leaving_on, Dani, 16 Nov
 * 2026). Their claim on the room ends that day, so the next resident can be
 * booked from the day after; the bed itself moves only when the room is
 * handed back. null clears it - the room is theirs to the end date again.
 *
 * Giving days back (a later date, or none) is refused when someone is already
 * booked into them, by the same check every placement uses.
 */
async function saveLeavingOn(sb: any, residentId: string, on: string | null) {
  // the check and the write in one locked step - set_leaving_on, 20261116100000_leaving_on.sql
  const { data, error } = await sb.rpc("set_leaving_on", { p_resident: residentId, p_on: on });
  if (error && /set_leaving_on|schema cache|does not exist/i.test(error.message))
    throw new Error("The database needs the leaving-date update (20261116100000_leaving_on.sql) first.");
  if (error) throw new Error(error.message);
  const out = data as { ok: boolean; error?: string };
  if (!out?.ok) throw new Error(out?.error ?? "Could not save the leaving date.");
}

/**
 * The day the room was handed back - the latest tenancy's moved_out_on, the
 * stay move_out writes to (Dani, 28 Oct 2026). One reader for the statement's
 * Room step and for the Close check.
 */
async function handedBackOn(sb: any, residentId: string): Promise<string | null> {
  return day10((await latestStay(sb, residentId))?.moved_out_on);
}

export const getCheckout = createServerFn({ method: "GET" })
  .inputValidator((d) => rid.parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { readStatement, totals } = await import("@/lib/checkout.server");
    let s = await readStatement(sb, data.residentId);
    let stay = await latestStay(sb, data.residentId);
    // started 14-16 Nov 2026, the date was kept on the statement: it moves onto the tenancy, once
    if (s?.draft.leavingOn && stay && "leaving_on" in stay && !stay.leaving_on && !stay.moved_out_on) {
      await saveLeavingOn(sb, data.residentId, s.draft.leavingOn).catch(() => {});
      stay = await latestStay(sb, data.residentId);
    }
    const leavingOn = day10(stay?.leaving_on) ?? (stay && "leaving_on" in stay ? null : (s?.draft.leavingOn ?? null));
    const now = await moneyNow(data.residentId, s?.draft.type, leavingOn ?? undefined);
    /*
     * What is owed changes as payments come in (Dani, 2 Oct 2026): the draft's
     * "Outstanding on ..." lines follow the invoices as they are now - a paid
     * one drops out - and the deductions admin added stay. Issued already, it
     * then shows as changed, to be issued again.
     */
    if (s && !s.settled && !s.refund) {
      // the kept amounts stay as admin left them - edited or removed, at Brachtia's discretion
      // (Dani, 6 Oct 2026); they are worked out again only when the kind of checkout changes
      const fresh = [...now.outstanding, ...s.draft.lines.filter((l) => l.source !== "outstanding")];
      if (JSON.stringify(fresh) !== JSON.stringify(s.draft.lines)) {
        s = { ...s, draft: { ...s.draft, lines: fresh } };
        const { writeStatement } = await import("@/lib/checkout.server");
        await writeStatement(sb, data.residentId, s);
      }
    }
    const paths = s ? [...s.draft.lines, ...s.versions.flatMap((v) => v.lines)].flatMap((l) => l.photos) : [];
    const { photoUrls } = await import("@/lib/inventory.server");
    const latest = s?.versions.at(-1) ?? null;
    // the balance invoiced at signing: paid yet?
    let csPaid = false;
    if (s?.settled?.csInvoiceNumber) {
      const { data: cs } = await sb.from("invoices").select("status").eq("number", s.settled.csInvoiceNumber).maybeSingle();
      csPaid = cs?.status === "paid";
    }
    return {
      statement: s,
      csPaid,
      deposits: now.deposits,
      outstanding: now.outstanding,
      draftTotals: totals(now.deposits, s?.draft.lines ?? [...now.outstanding, ...now.forfeits]),
      photos: await photoUrls(sb, [...new Set(paths)]),
      initialPaid: now.initialPaid,
      /** the Room step: the day they handed the room back, or null */
      handedBackOn: day10(stay?.moved_out_on),
      /** the kind the dates say, and the kind in use */
      suggested: now.suggested,
      type: now.type,
      /** the start card works the suggestion out again from these as the leaving date is typed */
      moveIn: now.moveIn,
      tenancyEnd: now.tenancyEnd,
      leavingOn,
      // the draft or the deposits differ from what was issued last: it can be issued again
      changed:
        !!s &&
        !s.settled &&
        (!latest ||
          JSON.stringify(latest.lines) !== JSON.stringify(s.draft.lines) ||
          latest.notes !== s.draft.notes ||
          (latest.type ?? "end_of_tenancy") !== now.type ||
          JSON.stringify(latest.deposits) !== JSON.stringify(now.deposits)),
    };
  });

/** Start the statement: a number of its own, and every unpaid invoice already in it. */
export const startCheckout = createServerFn({ method: "POST" })
  .inputValidator((d) => rid.extend({ type: typeSchema, leavingOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { nextNumber, readStatement, writeStatement } = await import("@/lib/checkout.server");
    if (await readStatement(sb, data.residentId)) throw new Error("This resident already has a checkout statement.");
    const now = await moneyNow(data.residentId, data.type);
    // a cancellation never moved in: there is no room to leave
    if (data.leavingOn && data.type !== "cancellation") await saveLeavingOn(sb, data.residentId, data.leavingOn);
    // moved in: the move-in money first - only a cancellation settles an unpaid initial invoice (Dani, 2 Oct 2026)
    if (data.type !== "cancellation" && !now.initialPaid) throw new Error("The initial payment has to be paid in full first - or choose Cancellation.");
    const number = await nextNumber(sb);
    const { data: who } = await sb.from("residents").select("full_name, resident_code, quickbooks_id").eq("id", data.residentId).maybeSingle();
    await writeStatement(sb, data.residentId, {
      number,
      createdAt: new Date().toISOString(),
      issuedTo: { name: String(who?.full_name ?? ""), code: String(who?.resident_code || who?.quickbooks_id || "") },
      draft: { lines: [...now.outstanding, ...now.forfeits], notes: "", type: data.type },
      versions: [],
    });
    return { number };
  });

/**
 * Start over (Dani, 4 Oct 2026): the statement and its versions go, so a
 * different checkout can be tried. Only before the resident signs - once
 * signed, money has moved (deposit applied, CS invoice, credit note). Its CN
 * number is not given out again.
 */
export const discardCheckout = createServerFn({ method: "POST" })
  .inputValidator((d) => rid.parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { readStatement } = await import("@/lib/checkout.server");
    const s = await readStatement(sb, data.residentId);
    if (!s) return { ok: true as const };
    if (s.settled || s.refund || s.versions.some((v) => v.signed)) throw new Error("Signed already - it can no longer be discarded.");
    const stay = await latestStay(sb, data.residentId);
    if (stay?.leaving_on && !stay.moved_out_on) await saveLeavingOn(sb, data.residentId, null);
    const bucket = sb.storage.from("resident-documents");
    const list = async (folder: string) =>
      (((await bucket.list(folder, { limit: 1000 })).data ?? []) as { name: string; id: string | null }[])
        .filter((f) => f.id)
        .map((f) => `${folder}/${f.name}`);
    const files = [...(await list(`checkout/${data.residentId}`)), ...(await list(`checkout/${data.residentId}/photos`))];
    if (files.length) await bucket.remove(files);
    return { ok: true as const };
  });

/** Change (or clear) the leaving date on the statement's Room step, until the room is handed back. */
export const setLeavingDate = createServerFn({ method: "POST" })
  .inputValidator((d) => rid.extend({ leavingOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() }).parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    await saveLeavingOn(sb, data.residentId, data.leavingOn);
    return { ok: true as const };
  });

export const saveCheckoutDraft = createServerFn({ method: "POST" })
  .inputValidator((d) => rid.extend({ lines: z.array(lineSchema).max(60), notes: z.string().max(2000), type: typeSchema.optional() }).parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { readStatement, writeStatement } = await import("@/lib/checkout.server");
    const s = await readStatement(sb, data.residentId);
    if (!s) throw new Error("Start the statement first.");
    if (s.refund || s.settled) throw new Error("This statement is signed and paid - it can no longer change.");
    const folder = `checkout/${data.residentId}/photos/`;
    const type = data.type ?? s.draft.type;
    // a new kind of checkout keeps different things: its lines come again from the money
    const typed = type !== s.draft.type ? await moneyNow(data.residentId, type) : null;
    // what admin typed - deductions and amounts also due to them - stays when the kind changes
    const typedByAdmin = (l: { source: string }) => l.source === "deduction" || l.source === "credit";
    const lines = [
      ...(typed ? [...typed.outstanding, ...typed.forfeits] : data.lines.filter((l) => !typedByAdmin(l))),
      ...data.lines
        .filter((l) => typedByAdmin(l) && (l.label.trim() || l.amount))
        .map((l) => ({ ...l, label: l.label.trim(), photos: l.photos.filter((p) => p.startsWith(folder)) })),
    ];
    await writeStatement(sb, data.residentId, {
      ...s,
      draft: { ...s.draft, lines: lines as import("@/lib/checkout.server").CheckoutLine[], notes: data.notes, ...(type ? { type } : {}) },
    });
    return { ok: true as const };
  });

/** A deduction's photo - optional evidence, shown to the resident in the PDF. */
export const uploadCheckoutPhoto = createServerFn({ method: "POST" })
  .inputValidator((d: FormData) => d)
  .handler(async ({ data }) => {
    const sb = await admin();
    const residentId = String(data.get("residentId") ?? "");
    const file = data.get("file");
    if (!/^[0-9a-f-]{36}$/.test(residentId) || !(file instanceof File)) throw new Error("No photo");
    if (file.size > 4 * 1024 * 1024) throw new Error("That photo is too large");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
    const png = bytes[0] === 0x89 && bytes[1] === 0x50;
    if (!jpg && !png) throw new Error("Use a JPG or PNG photo");
    const { putFile } = await import("@/lib/checkout.server");
    const path = `checkout/${residentId}/photos/${crypto.randomUUID().slice(0, 12)}.${jpg ? "jpg" : "png"}`;
    await putFile(sb, path, bytes, jpg ? "image/jpeg" : "image/png");
    const { photoUrls } = await import("@/lib/inventory.server");
    return { path, url: (await photoUrls(sb, [path]))[path] ?? "" };
  });

/**
 * Issue the draft as the next version: the deposits as they stand today, the
 * deductions, the PDF signed for Brachtia by whoever issues it (Issued by,
 * Dani 4 Nov 2026). An earlier version is kept as it was; only the latest is
 * for the resident to sign.
 */
export const issueCheckout = createServerFn({ method: "POST" })
  .inputValidator((d) => rid.extend({ issuedBy: z.string().min(1, "Choose who is issuing it").max(80) }).parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { buildStatementPdf, putFile, readStatement, sha256, totals, writeStatement } = await import("@/lib/checkout.server");
    const s = await readStatement(sb, data.residentId);
    if (!s) throw new Error("Start the statement first.");
    if (s.refund || s.settled) throw new Error("This statement is signed and paid - it can no longer change.");
    const { requireSigner, requireStaff } = await import("@/lib/staff.server");
    await requireStaff(sb, data.issuedBy, "Choose who is issuing it");
    const issuedBy = await requireSigner(sb, data.issuedBy);
    const now = await moneyNow(data.residentId, s.draft.type);
    const v = (s.versions.at(-1)?.v ?? 0) + 1;
    const version = {
      v,
      issuedAt: new Date().toISOString(),
      issuedBy,
      type: now.type,
      deposits: now.deposits,
      lines: s.draft.lines,
      notes: s.draft.notes,
      ...totals(now.deposits, s.draft.lines),
      pdfPath: `checkout/${data.residentId}/v${v}.pdf`,
      pdfSha256: "",
    };
    const bytes = await buildStatementPdf(sb, data.residentId, s, version);
    await putFile(sb, version.pdfPath, bytes, "application/pdf");
    version.pdfSha256 = await sha256(bytes);
    await writeStatement(sb, data.residentId, { ...s, versions: [...s.versions, version] });
    return { v };
  });

/**
 * The draft as its PDF would look, before it is issued (Dani, 5 Oct 2026) -
 * nothing is saved and no version is made.
 */
export const previewCheckout = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    rid.extend({ lines: z.array(lineSchema).max(60), notes: z.string().max(2000), issuedBy: z.string().max(80).optional() }).parse(d),
  )
  .handler(async ({ data }) => {
    const sb = await admin();
    const { buildStatementPdf, readStatement, totals } = await import("@/lib/checkout.server");
    // the one chosen in Issued by, as it will be signed; nobody chosen yet: no signature
    const issuedBy = await (await import("@/lib/staff.server")).signerFor(sb, data.issuedBy);
    const s = await readStatement(sb, data.residentId);
    if (!s) throw new Error("Start the statement first.");
    const now = await moneyNow(data.residentId, s.draft.type);
    const lines = data.lines as import("@/lib/checkout.server").CheckoutLine[];
    const version = {
      v: (s.versions.at(-1)?.v ?? 0) + 1,
      issuedAt: new Date().toISOString(),
      type: now.type,
      deposits: now.deposits,
      lines,
      notes: data.notes,
      ...totals(now.deposits, lines),
      pdfPath: "",
      pdfSha256: "",
      issuedBy,
    };
    const bytes = await buildStatementPdf(sb, data.residentId, s, version);
    return { base64: toBase64(bytes) };
  });

/** A version's PDF: as issued, as signed, or - the latest, once paid - with the refund. */
export const checkoutPdf = createServerFn({ method: "GET" })
  .inputValidator((d) => rid.extend({ v: z.number().int().min(1) }).parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { buildStatementPdf, getFile, readStatement } = await import("@/lib/checkout.server");
    const s = await readStatement(sb, data.residentId);
    const v = s?.versions.find((x) => x.v === data.v);
    if (!s || !v) throw new Error("Not found");
    const last = s.versions.at(-1)?.v === v.v;
    const bytes = last && s.refund ? await buildStatementPdf(sb, data.residentId, s, v, true) : await getFile(sb, v.signed?.pdfPath ?? v.pdfPath);
    if (!bytes) throw new Error("The PDF could not be found");
    return { base64: toBase64(bytes) };
  });

/** Pay the refund and keep its proof - only once the resident has signed the latest version. */
export const recordCheckoutRefund = createServerFn({ method: "POST" })
  .inputValidator((d: FormData) => d)
  .handler(async ({ data }) => {
    const sb = await admin();
    const residentId = String(data.get("residentId") ?? "");
    const { putFile, readStatement, writeStatement } = await import("@/lib/checkout.server");
    const s = await readStatement(sb, residentId);
    const latest = s?.versions.at(-1);
    if (!s || !latest) throw new Error("Issue the statement first.");
    if (!latest.signed) throw new Error("The resident has to sign the latest version first.");
    if (s.refund) throw new Error("The refund is already recorded.");
    if (s.settled && s.settled.refund <= 0) throw new Error("Nothing is owed to the resident - the balance is invoiced in Collections.");
    const amount = Number(data.get("amount"));
    const paidOn = String(data.get("paidOn") ?? "");
    const method = String(data.get("method") ?? "").trim();
    const reference = String(data.get("reference") ?? "").trim();
    // who paid it out, as Collections keeps it (Dani, 6 Oct 2026)
    const recordedBy = String(data.get("recordedBy") ?? "").trim();
    if (!(amount >= 0) || !paidOn || !method) throw new Error("Enter the amount, date and method");
    if (!recordedBy) throw new Error("Choose who is recording this refund");
    const file = data.get("file");
    let proofPath = "";
    if (file instanceof File && file.size) {
      if (file.size > 8 * 1024 * 1024) throw new Error("The proof is larger than 8MB");
      const ext = /\.([a-z0-9]{1,5})$/i.exec(file.name)?.[1]?.toLowerCase() ?? "pdf";
      proofPath = `checkout/${residentId}/refund-proof.${ext}`;
      await putFile(sb, proofPath, new Uint8Array(await file.arrayBuffer()), file.type || "application/octet-stream");
    } else if (amount > 0) throw new Error("Attach the proof of the refund");
    await writeStatement(sb, residentId, { ...s, refund: { amount, paidOn, method, reference, proofPath, recordedAt: new Date().toISOString(), recordedBy } });
    return { ok: true as const };
  });

/**
 * Settled, and the money is in or out: admin makes the resident inactive here
 * (Dani, 2 Oct 2026) - a button, so it is seen to be done. The bed is freed on
 * the resident card; this keeps the date on the statement.
 */
export const markCheckoutInactive = createServerFn({ method: "POST" })
  .inputValidator((d) => rid.parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { readStatement, writeStatement } = await import("@/lib/checkout.server");
    const s = await readStatement(sb, data.residentId);
    if (!s?.settled) throw new Error("The resident has to sign the statement first.");
    // the Room step comes first - a cancellation never had the keys, its room is released on closing
    if ((s.draft.type ?? "end_of_tenancy") !== "cancellation" && !(await handedBackOn(sb, data.residentId)))
      throw new Error("Hand the room back first.");
    if (s.settled.refund > 0 && !s.refund) throw new Error("Record the refund first.");
    if (s.settled.owed > 0) {
      const { data: cs } = await sb.from("invoices").select("status").eq("number", s.settled.csInvoiceNumber ?? "").maybeSingle();
      if (cs?.status !== "paid") throw new Error(`${s.settled.csInvoiceNumber || "The settlement invoice"} has to be paid first.`);
    }
    const at = new Date().toISOString();
    await writeStatement(sb, data.residentId, { ...s, inactiveAt: at });
    return { at };
  });

export const refundProofUrl = createServerFn({ method: "GET" })
  .inputValidator((d) => rid.parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { readStatement } = await import("@/lib/checkout.server");
    const s = await readStatement(sb, data.residentId);
    if (!s?.refund?.proofPath) throw new Error("No proof");
    const { photoUrls } = await import("@/lib/inventory.server");
    return { url: (await photoUrls(sb, [s.refund.proofPath]))[s.refund.proofPath] ?? "" };
  });

/* ------------------------------------------------------- the resident's side */

async function residentForToken(sb: any, token: string) {
  const { residentForToken: find } = await import("@/lib/profile-link.functions");
  const found = await find(sb, token);
  if ("error" in found) return null;
  const { data: resident } = await sb.from("residents").select("id, full_name").eq("id", found.link.resident_id).maybeSingle();
  return resident ? { resident, linkId: String(found.link.id) } : null;
}

/** The latest issued version, for the signing page - nothing until one is issued. */
export const getResidentCheckout = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ token: z.string().min(16).max(128) }).parse(d))
  .handler(async ({ data }) => {
    const sb = await db();
    const found = await residentForToken(sb, data.token);
    if (!found) return null;
    const { getFile, readStatement } = await import("@/lib/checkout.server");
    const s = await readStatement(sb, found.resident.id);
    const v = s?.versions.at(-1);
    if (!s || !v) return null;
    const bytes = await getFile(sb, v.signed?.pdfPath ?? v.pdfPath);
    return {
      number: s.number,
      v: v.v,
      net: v.net,
      signed: !!v.signed,
      refunded: !!s.refund,
      pdf: bytes ? { ok: true as const, base64: toBase64(bytes), gaps: [] as string[] } : { ok: false as const, error: "Not found" },
    };
  });

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** The resident agrees to the latest version and signs it. */
export const signCheckout = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z
      .object({
        token: z.string().min(16).max(128),
        v: z.number().int().min(1),
        typedName: z.string().trim().min(1).max(200),
        agreed: z.literal(true),
        png: z.string().min(100).max(600_000),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const sb = await db();
    const found = await residentForToken(sb, data.token);
    if (!found) return { ok: false as const, error: "This link is not valid." };
    const { buildStatementPdf, putFile, readStatement, sha256, writeStatement } = await import("@/lib/checkout.server");
    const s = await readStatement(sb, found.resident.id);
    const v = s?.versions.at(-1);
    if (!s || !v) return { ok: false as const, error: "There is no statement to sign." };
    // a newer version was issued while they were reading: that is the one to sign
    if (v.v !== data.v) return { ok: false as const, error: "Brachtia has updated this statement. Please read the new version." };
    if (v.signed) return { ok: false as const, error: "This statement is already signed." };
    if (norm(data.typedName) !== norm(String(found.resident.full_name ?? ""))) {
      return { ok: false as const, error: "Type your full name exactly as it appears on your documents." };
    }
    const png = Uint8Array.from(atob(data.png), (c) => c.charCodeAt(0));
    if (png[0] !== 0x89 || png[1] !== 0x50) return { ok: false as const, error: "The signature could not be read. Please sign again." };
    const h = getRequest()?.headers;
    const at = new Date().toISOString();
    const signaturePath = `checkout/${found.resident.id}/v${v.v}-signature.png`;
    await putFile(sb, signaturePath, png, "image/png");
    const signed: NonNullable<import("@/lib/checkout.server").CheckoutVersion["signed"]> = {
      at,
      typedName: data.typedName.trim(),
      ip: h?.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h?.get("x-real-ip") ?? "",
      userAgent: h?.get("user-agent") ?? "",
      profileLinkId: found.linkId,
      signaturePath,
      signatureSha256: await sha256(png),
      pdfPath: `checkout/${found.resident.id}/v${v.v}-signed.pdf`,
      pdfSha256: "",
    };
    const withSig = { ...v, signed };
    const bytes = await buildStatementPdf(sb, found.resident.id, s, withSig);
    await putFile(sb, signed.pdfPath, bytes, "application/pdf");
    signed.pdfSha256 = await sha256(bytes);
    const signedStatement = { ...s, versions: [...s.versions.slice(0, -1), withSig] };
    await writeStatement(sb, found.resident.id, signedStatement);
    try {
      await settle(sb, found.resident.id, signedStatement, withSig);
    } catch (e) {
      // signed either way; admin sees it unsettled and can look into it
      console.error("checkout settle failed", e);
    }
    return { ok: true as const };
  });

/* ------------------------------------------------------------ settling up */

const round2 = (n: number) => Math.round(n * 100) / 100;

/** what a signed statement counted as paid on one invoice - its deposit lines for it, added up */
export const statementPaidFor = (
  deposits: { amount: number; invoiceNumber: string }[],
  invoiceNumber: string,
) =>
  round2(
    deposits
      .filter((d) => invoiceNumber && d.invoiceNumber === invoiceNumber)
      .reduce((n, d) => n + Number(d.amount || 0), 0),
  );

/**
 * The deposit applied to an invoice: a payment and its receipt, saved the way
 * every payment is (recordInvoicePayment, 15 Oct 2026) - never more than the
 * invoice owes when it is saved, and once per statement and invoice however
 * often settling is run. Returns what was applied.
 */
async function applyPayment(sb: any, inv: any, amount: number, reference: string) {
  const { recordInvoicePayment, PaymentRefused } = await import("@/lib/payments.server");
  try {
    const saved = await recordInvoicePayment(sb, {
      invoiceId: inv.id,
      amount,
      paidOn: klToday(),
      method: DEPOSIT_APPLIED_METHOD,
      reference,
      proofPath: "",
      description: "Deposit applied at checkout",
      recordedBy: "Checkout",
      requestKey: `checkout:${reference}:${inv.id}`,
      capToOwing: true,
    });
    return Number(saved.payment.amount);
  } catch (err) {
    // paid in full since the statement was read: nothing to apply
    if (err instanceof PaymentRefused && err.code === "nothing_owing") return 0;
    throw err;
  }
}

/**
 * Once the resident signs: the deposit pays each unpaid invoice first, then the
 * deductions. Left over is a credit note to pay (Payables); short is a
 * Checkout settlement invoice for the rest (Collections). Done once.
 */
async function settle(sb: any, residentId: string, s: import("@/lib/checkout.server").CheckoutStatement, v: import("@/lib/checkout.server").CheckoutVersion) {
  if (s.settled) return;
  let left = v.held;
  const applied: { invoiceNumber: string; amount: number }[] = [];
  for (const l of v.lines.filter((x) => x.source === "outstanding" && x.invoiceNumber)) {
    const { data: inv } = await sb.from("invoices").select("*").eq("number", l.invoiceNumber).eq("resident_id", residentId).maybeSingle();
    if (!inv) continue;
    const { data: pays } = await sb.from("payments").select("amount").eq("invoice_id", inv.id);
    const owing = round2(Number(inv.total || 0) - ((pays ?? []) as any[]).reduce((n, p) => n + Number(p.amount || 0), 0));
    const amount = round2(Math.min(left, owing));
    if (amount <= 0) continue;
    const done = await applyPayment(sb, inv, amount, s.number);
    if (done <= 0) continue;
    applied.push({ invoiceNumber: String(inv.number), amount: done });
    left = round2(left - done);
  }
  // what admin added, and what the kind of checkout keeps
  // (credit lines are already in v.held, with the deposits)
  const deductions = v.lines.filter((x) => x.source !== "outstanding" && x.source !== "credit");
  const manual = round2(deductions.reduce((n, x) => n + x.amount, 0));
  const refund = round2(Math.max(0, left - manual));
  const owed = round2(Math.max(0, manual - left));
  let csInvoiceNumber: string | undefined;
  if (owed > 0) {
    // the resident's details as their move-in invoice has them
    const { data: first } = await sb
      .from("invoices")
      .select("full_name, email, phone, university, nationality, residence_name, room_name, occupancy, tenancy_start, tenancy_end, monthly_rent, payment_frequency, company, occupation, tenancy_id")
      .eq("resident_id", residentId)
      .eq("invoice_type", "initial")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    const today = klToday();
    const { data: inv, error } = await sb
      .from("invoices")
      .insert({
        ...(first ?? {}),
        resident_id: residentId,
        invoice_type: "checkout",
        invoice_date: today,
        payment_terms: "NET14",
        issued_at: new Date().toISOString(),
        total: owed,
        deposits_total: 0,
        notes: `Checkout settlement - statement ${s.number}`,
      })
      .select("id, number")
      .maybeSingle();
    if (error) throw new Error(error.message);
    const items = [
      ...deductions.map((x) => ({ label: x.label, kind: "charge", amount: x.amount })),
      ...(left > 0 ? [{ label: `Deposit applied (${s.number})`, kind: "charge", amount: -left }] : []),
    ];
    await sb.from("invoice_items").insert(items.map((x, i) => ({ invoice_id: inv.id, ...x, quantity: 1, sort_order: i })));
    const { recordInvoiceVersion } = await import("@/lib/document-versions.functions");
    await recordInvoiceVersion(sb, String(inv.id));
    csInvoiceNumber = String(inv.number ?? "");
  }
  // a cancellation: the initial invoice is not chased any more - what was paid on it is on this statement
  if (v.type === "cancellation") {
    const { data: initial } = await sb.from("invoices").select("id, number, total, status").eq("resident_id", residentId).eq("invoice_type", "initial");
    for (const inv of (initial ?? []) as any[]) {
      if (inv.status === "paid" || inv.status === "void") continue;
      /*
       * Voided only while what is paid on it is what the signed statement counted
       * (its deposit lines for this invoice) - checked with the invoice locked
       * (16 Oct 2026). A payment saved since is not on the statement, so the
       * invoice is left live for admin to look at, never silently dropped.
       */
      const paid = statementPaidFor(v.deposits, String(inv.number ?? ""));
      const { data: r, error } = await sb.rpc("void_invoice_if_unpaid", {
        p_invoice: inv.id,
        p_expect_paid: paid,
      });
      if (error) throw new Error(error.message);
      if (!r?.ok && r?.error !== "already_void")
        console.warn(`checkout cancellation: ${inv.id} not voided - paid on since the statement`);
    }
  }
  const { writeStatement } = await import("@/lib/checkout.server");
  await writeStatement(sb, residentId, { ...s, settled: { at: new Date().toISOString(), applied, refund, owed, ...(csInvoiceNumber ? { csInvoiceNumber } : {}) } });
}

/* ----------------------------------------------------------------- Payables */

/**
 * Money out (Dani, 2 Oct 2026): every credit note Brachtia owes a resident,
 * issued or paid - beside Collections, which is money in. Two kinds, one list:
 *   checkout  the checkout statement's refund (CS/...)
 *   credit    account credit no invoice can take, paid back (CN/RF/..., 13-14 Oct 2026)
 * The Payables tab reads every resident; a resident's Payments tab reads only
 * theirs - the same rows, so the two cannot disagree.
 */
async function payableRows(sb: any, only?: string) {
  const { readStatement } = await import("@/lib/checkout.server");
  const { creditNotes, creditResidents } = await import("@/lib/account-credit.server");
  let checkoutIds: string[];
  if (only) checkoutIds = [only];
  else {
    const { data: folders } = await sb.storage.from("resident-documents").list("checkout", { limit: 1000 });
    checkoutIds = ((folders ?? []) as { name: string; id: string | null }[]).filter((f) => !f.id && /^[0-9a-f-]{36}$/.test(f.name)).map((f) => f.name);
  }
  const creditIds = only ? [only] : await creditResidents(sb);
  const ids = [...new Set([...checkoutIds, ...creditIds])];
  const { data: people } = ids.length ? await sb.from("residents").select("id, full_name, resident_code").in("id", ids) : { data: [] };
  const who = new Map(((people ?? []) as any[]).map((p) => [p.id, p]));
  // the resident as they are now; else who the document was issued to
  const person = (id: string, issuedTo?: { name?: string; code?: string }) => ({
    residentId: id,
    name: String(who.get(id)?.full_name || issuedTo?.name || ""),
    code: String(who.get(id)?.resident_code || issuedTo?.code || ""),
  });
  const rows = [];
  for (const id of checkoutIds) {
    const s = await readStatement(sb, id);
    const v = s?.versions.at(-1);
    if (!s || !v) continue;
    // only once the resident has signed it (Dani, 2 Oct 2026): before that it is not owed yet
    if (!s.settled) continue;
    const amount = s.settled.refund;
    if (amount <= 0) continue;
    rows.push({
      ...person(id, s.issuedTo),
      kind: "checkout" as const,
      number: s.number,
      version: v.v as number | null,
      issuedAt: v.issuedAt,
      amount,
      status: s.refund ? "Paid" : "To pay",
      paidOn: s.refund?.paidOn ?? "",
      // for View, the way Collections opens an invoice: its lines, then the payment
      held: v.held,
      deducted: v.deducted,
      // what is also due to them shows with the deposits it is added to (held)
      deposits: [...v.deposits, ...v.lines.filter((l) => l.source === "credit")].map((d) => ({ label: d.label, amount: d.amount })),
      lines: v.lines.filter((l) => l.source !== "credit").map((l) => ({ label: l.label, amount: l.amount })),
      issuedBy: "",
      refund: s.refund
        ? { amount: s.refund.amount, paidOn: s.refund.paidOn, method: s.refund.method, reference: s.refund.reference, recordedBy: s.refund.recordedBy ?? "", hasProof: !!s.refund.proofPath }
        : null,
    });
  }
  for (const id of creditIds) {
    for (const n of await creditNotes(sb, id)) {
      rows.push({
        ...person(id, { name: n.residentName, code: n.residentCode }),
        kind: "credit" as const,
        number: n.number,
        version: null,
        issuedAt: n.at,
        amount: n.amount,
        status: n.refund ? "Paid" : "To pay",
        paidOn: n.refund?.paidOn ?? "",
        held: 0,
        deducted: 0,
        deposits: [] as { label: string; amount: number }[],
        // the breakdown kept with the note - credit given, then what took from it
        lines: n.lines,
        issuedBy: n.issuedBy,
        refund: n.refund
          ? { amount: n.refund.amount, paidOn: n.refund.paidOn, method: n.refund.method, reference: n.refund.reference, recordedBy: n.refund.recordedBy, hasProof: !!n.refund.proofPath }
          : null,
      });
    }
  }
  return rows.sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
}

export type PayableRow = Awaited<ReturnType<typeof payableRows>>[number];

export const listPayables = createServerFn({ method: "GET" }).handler(async () => payableRows(await admin()));

/** One resident's credit notes - their Payments tab shows the section only when there is one. */
export const listResidentPayables = createServerFn({ method: "GET" })
  .inputValidator((d) => rid.parse(d))
  .handler(async ({ data }) => payableRows(await admin(), data.residentId));

/**
 * Issue a credit note for the account credit no invoice can take (13 Oct
 * 2026) - the button on the Payments tab. The amount is worked out on the
 * server (creditOutlook), never typed.
 */
export const issueAccountCreditNote = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ residentId: z.string().uuid(), issuedBy: z.string().min(1).max(80) }).parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { issueCreditNote } = await import("@/lib/account-credit.server");
    return issueCreditNote(sb, data.residentId, data.issuedBy);
  });

/** Pay a credit note's refund - the same form, method rules and proof as a checkout refund. */
export const recordCreditNoteRefundFn = createServerFn({ method: "POST" })
  .inputValidator((d: FormData) => d)
  .handler(async ({ data }) => {
    const sb = await admin();
    const residentId = String(data.get("residentId") ?? "");
    const number = String(data.get("creditNote") ?? "");
    if (!z.string().uuid().safeParse(residentId).success || !number) throw new Error("Which credit note?");
    const amount = Number(data.get("amount"));
    const paidOn = String(data.get("paidOn") ?? "");
    const method = String(data.get("method") ?? "").trim();
    const reference = String(data.get("reference") ?? "").trim();
    const recordedBy = String(data.get("recordedBy") ?? "").trim();
    if (!(amount > 0) || !paidOn || !method) throw new Error("Enter the amount, date and method");
    if (!recordedBy) throw new Error("Choose who is recording this refund");
    const { putCreditFile, recordCreditNoteRefund } = await import("@/lib/account-credit.server");
    const file = data.get("file");
    let proofPath = "";
    if (file instanceof File && file.size) {
      if (file.size > 8 * 1024 * 1024) throw new Error("The proof is larger than 8MB");
      const ext = /\.([a-z0-9]{1,5})$/i.exec(file.name)?.[1]?.toLowerCase() ?? "pdf";
      proofPath = `account-credit/${residentId}/${number.replace(/\//g, "-")}-proof.${ext}`;
      await putCreditFile(sb, proofPath, new Uint8Array(await file.arrayBuffer()), file.type || "application/octet-stream");
    } else throw new Error("Attach the proof of the refund");
    await recordCreditNoteRefund(sb, residentId, number, { amount, paidOn, method, reference, proofPath, recordedBy, recordedAt: new Date().toISOString() });
    return { ok: true as const };
  });

/**
 * An account credit note as its PDF prints it (Dani, 14 Oct 2026) - the shared
 * credit-note design (credit-note-pdf.ts), its breakdown as kept when issued.
 * The browser draws it, as it draws an invoice.
 */
export const creditNoteDoc = createServerFn({ method: "GET" })
  .inputValidator((d) => z.object({ residentId: z.string().uuid(), number: z.string().min(1) }).parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { creditNotes } = await import("@/lib/account-credit.server");
    const note = (await creditNotes(sb, data.residentId)).find((n) => n.number === data.number);
    if (!note) throw new Error("Credit note not found");
    const { residentParticulars } = await import("@/lib/checkout.server");
    const p = await residentParticulars(sb, data.residentId);
    const { CREDIT_NOTE_CATEGORIES } = await import("@/lib/invoice-category");
    return {
      number: note.number,
      subtitle: CREDIT_NOTE_CATEGORIES.refund.label,
      date: note.at,
      resident: {
        name: p.name || note.residentName,
        code: p.code || note.residentCode,
        residence: [p.residence, p.unit].filter(Boolean).join(" · "),
        room: p.room,
        tenancyStart: p.tenancyStart,
        tenancyEnd: p.tenancyEnd,
      },
      heading: "ACCOUNT CREDIT",
      lines: note.lines,
      totalLabel: "Left over",
      resultLabel: "REFUND TO THE RESIDENT",
      notes: "Account credit no invoice can take - nothing is left to bill - paid back to the resident.",
    };
  });

export const creditNoteProofUrl = createServerFn({ method: "GET" })
  .inputValidator((d) => z.object({ residentId: z.string().uuid(), number: z.string().min(1) }).parse(d))
  .handler(async ({ data }) => {
    const sb = await admin();
    const { creditNotes } = await import("@/lib/account-credit.server");
    const note = (await creditNotes(sb, data.residentId)).find((n) => n.number === data.number);
    if (!note?.refund?.proofPath) throw new Error("No proof");
    const { data: signed } = await sb.storage.from("resident-documents").createSignedUrl(note.refund.proofPath, 300);
    return { url: String(signed?.signedUrl ?? "") };
  });
