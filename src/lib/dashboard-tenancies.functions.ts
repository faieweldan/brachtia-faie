import { createServerFn } from "@tanstack/react-start";

import type { Arrival, Checkout, Enquiry, TenancyStay } from "@/lib/dashboard-tenancies";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The facts behind Bookings & Tenancies on the dashboard (1 Dec 2026). Its own
 * request, apart from the money and occupancy cards (live's per-request
 * budget, MISTAKES-TO-AVOID 21 Oct 2026).
 *
 *   stays      every tenancy on a bed. Its first end is the end before any
 *              renewal or extension - read from the Update Tenancy events, only
 *              for residents who have a folder (one listing, a file each)
 *   arrivals   a check-in appointment Completed is the resident arriving (the
 *              Appointments page and Record check-in both set it). A migrated
 *              resident - status Active, which only the import sets - with no
 *              check-in recorded arrived on their start date
 *   checkouts  every checkout statement: its kind as issued (else as drafted,
 *              else as the dates say) and the day they leave
 *   enquiries  bookings from the website, those closed as a duplicate left out
 */
export const dashboardTenancies = createServerFn({ method: "GET" }).handler(
  async (): Promise<{
    stays: TenancyStay[];
    arrivals: Arrival[];
    checkouts: Checkout[];
    enquiries: Enquiry[];
  }> => {
    // admin only: the session is checked on the server before the database is read
    const { adminDb } = await import("@/lib/admin-session.server");
    const sb = await adminDb();
    const { allRows } = await import("@/lib/all-rows");
    const { CHECKIN_TYPE } = await import("@/lib/checkin");
    const { checkoutTypeFor } = await import("@/lib/checkout-types");
    const { readStatement } = await import("@/lib/checkout.server");
    const { readEvents } = await import("@/lib/tenancy-events.server");
    const { klToday } = await import("@/lib/kl-date");
    const today = klToday();
    const day = (v: unknown) => String(v ?? "").slice(0, 10);
    const KL = "Asia/Kuala_Lumpur";

    const [tenancies, enquiries, checkIns, migrated, outFolders, changeFolders] = await Promise.all(
      [
        allRows(() =>
          sb
            .from("tenancies")
            .select(
              "id, resident_id, enquiry_id, bed_id, start_date, end_date, moved_out_on, leaving_on",
            )
            .not("bed_id", "is", null)
            .order("id"),
        ),
        allRows(() =>
          sb
            .from("enquiries")
            .select("id, resident_id, created_at, fee_received_at, status, close_reason")
            .order("id"),
        ),
        allRows(() =>
          sb
            .from("appointments")
            .select("id, resident_id, enquiry_id, starts_at")
            .eq("type_slug", CHECKIN_TYPE)
            .eq("status", "completed")
            .order("id"),
        ),
        allRows(() => sb.from("residents").select("id").eq("status", "Active").order("id")),
        sb.storage.from("resident-documents").list("checkout", { limit: 10000 }),
        sb.storage.from("resident-documents").list("tenancy-change", { limit: 10000 }),
      ],
    );
    const rows = tenancies as any[];

    /* ---- renewals and extensions, from Update Tenancy ---- */
    const changed = ((changeFolders.data ?? []) as any[])
      .map((f) => String(f.name))
      .filter((n) => !n.endsWith(".json"));
    const stayingOn = new Set<string>();
    const firstEnd = new Map<string, string>();
    for (const events of await Promise.all(changed.map((id) => readEvents(sb, id))))
      for (const ev of events) {
        if (ev.cancelled || ev.flags?.date === "none" || !ev.flags?.date) continue;
        stayingOn.add(ev.tenancyId);
        // once it took effect the tenancy's end moved: its old end is the expiry month
        const from = ev.effectiveAt ? ev.scheduleEnd?.from : "";
        if (from && (!firstEnd.has(ev.tenancyId) || from < firstEnd.get(ev.tenancyId)!))
          firstEnd.set(ev.tenancyId, from);
      }

    /* ---- checkouts ---- */
    const latest = new Map<string, any>();
    for (const t of [...rows].sort((a, b) => day(a.start_date).localeCompare(day(b.start_date))))
      if (t.resident_id) latest.set(String(t.resident_id), t);
    const outIds = ((outFolders.data ?? []) as any[]).map((f) => String(f.name));
    const statements = await Promise.all(
      outIds.map(async (id) => [id, await readStatement(sb, id)] as const),
    );
    const checkouts: Checkout[] = [];
    const started = new Set<string>();
    for (const [residentId, s] of statements) {
      if (!s) continue;
      const t = latest.get(residentId);
      if (t) started.add(String(t.id));
      const on = day(t?.moved_out_on) || day(t?.leaving_on) || day(s.createdAt);
      const issued = s.versions.at(-1);
      checkouts.push({
        residentId,
        on,
        // a version issued before 2 Oct 2026 has no kind: those were end of tenancy
        type: issued
          ? (issued.type ?? "end_of_tenancy")
          : (s.draft.type ?? checkoutTypeFor(day(t?.start_date), day(t?.end_date), on)),
      });
    }

    const stays: TenancyStay[] = rows.map((t) => ({
      id: String(t.id),
      bedId: String(t.bed_id),
      start: day(t.start_date),
      end: day(t.end_date),
      firstEnd: firstEnd.get(t.id) ?? day(t.end_date),
      leavingOn: day(t.leaving_on),
      movedOutOn: day(t.moved_out_on),
      stayingOn: stayingOn.has(t.id),
      checkoutStarted: started.has(String(t.id)),
    }));

    /* ---- arrivals ---- */
    const arrivals: Arrival[] = (checkIns as any[]).map((a) => ({
      on: new Date(a.starts_at).toLocaleDateString("en-CA", { timeZone: KL }),
      ...(a.resident_id ? { residentId: String(a.resident_id) } : {}),
      ...(a.enquiry_id ? { enquiryId: String(a.enquiry_id) } : {}),
    }));
    const checkedIn = new Set(arrivals.map((a) => a.residentId));
    const first = new Map<string, string>();
    for (const t of rows) {
      const r = String(t.resident_id ?? "");
      const s = day(t.start_date);
      if (s && (!first.has(r) || s < first.get(r)!)) first.set(r, s);
    }
    for (const r of migrated as any[]) {
      const on = first.get(String(r.id));
      if (on && on <= today && !checkedIn.has(String(r.id)))
        arrivals.push({ residentId: String(r.id), on });
    }

    /* ---- enquiries ---- */
    const bookings: Enquiry[] = (enquiries as any[])
      .filter((e) => !(e.status === "closed" && e.close_reason === "Duplicate"))
      .map((e) => ({
        enquiryId: String(e.id),
        ...(e.resident_id ? { residentId: String(e.resident_id) } : {}),
        createdOn: new Date(e.created_at).toLocaleDateString("en-CA", { timeZone: KL }),
        feePaidOn: e.fee_received_at
          ? new Date(e.fee_received_at).toLocaleDateString("en-CA", { timeZone: KL })
          : "",
      }));

    return { stays, arrivals, checkouts, enquiries: bookings };
  },
);
