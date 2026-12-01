import { createServerFn } from "@tanstack/react-start";

import type { DashRoom, DashStay } from "@/lib/dashboard-occupancy";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The rooms and stays behind the dashboard's two monthly charts (1 Dec 2026).
 * Its own request, apart from the money cards: live gives each request a small
 * budget of time and calls (MISTAKES-TO-AVOID, 21 Oct 2026).
 *
 * Rooms - every room of a unit that is not deactivated, with its bed count.
 *
 * Stays - every tenancy on a bed, with its rent: the rent terms'
 * (rental_schedules), else the move-in invoice's, as rentInForce reads it;
 * and its rent changes, read only for residents who have an Update Tenancy
 * folder - one listing, then a file per stay that may have one.
 */
export const dashboardOccupancy = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ rooms: DashRoom[]; stays: DashStay[] }> => {
    // admin only: the session is checked on the server before the database is read
    const { adminDb } = await import("@/lib/admin-session.server");
    const sb = await adminDb();
    const { allRows } = await import("@/lib/all-rows");
    const { isMoveInInvoice } = await import("@/lib/invoices");

    const [units, rooms, beds, tenancies, schedules, initials] = await Promise.all([
      allRows(() => sb.from("units").select("id, deactivated_at").order("id")),
      allRows(() => sb.from("rooms").select("id, unit_id, letter").order("id")),
      allRows(() => sb.from("beds").select("id, room_id").order("id")),
      allRows(() =>
        sb
          .from("tenancies")
          .select(
            "id, resident_id, enquiry_id, bed_id, start_date, end_date, let_whole, moved_out_on, leaving_on",
          )
          .not("bed_id", "is", null)
          .order("id"),
      ),
      allRows(() => sb.from("rental_schedules").select("id, tenancy_id, monthly_rent").order("id")),
      allRows(() =>
        sb
          .from("invoices")
          .select(
            "id, invoice_type, status, notes, enquiry_id, resident_id, monthly_rent, created_at",
          )
          .eq("invoice_type", "initial")
          .order("id"),
      ),
    ]);

    /* ---- rooms ---- */
    const active = new Set((units as any[]).filter((u) => !u.deactivated_at).map((u) => u.id));
    const bedCount = new Map<string, number>();
    for (const b of beds as any[]) bedCount.set(b.room_id, (bedCount.get(b.room_id) ?? 0) + 1);
    const dashRooms: DashRoom[] = (rooms as any[])
      .filter((r) => active.has(r.unit_id))
      .map((r) => ({
        letter: String(r.letter ?? ""),
        beds: bedCount.get(r.id) ?? 0,
        unitId: String(r.unit_id),
      }));

    /* ---- rent ---- */
    const scheduleRent = new Map(
      (schedules as any[]).map((s) => [s.tenancy_id, Number(s.monthly_rent) || 0]),
    );
    // the move-in invoice, newest first - by booking, else by resident (initialInvoiceFor's choice)
    const moveIn = (initials as any[])
      .filter(isMoveInInvoice)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const invoiceRent = (t: any) =>
      Number(
        moveIn.find((i) =>
          t.enquiry_id ? i.enquiry_id === t.enquiry_id : i.resident_id === t.resident_id,
        )?.monthly_rent ?? 0,
      ) || 0;

    /* ---- rent changes: only where an Update Tenancy folder exists ---- */
    const { readRentSteps } = await import("@/lib/rent-schedule.server");
    const { data: folders } = await sb.storage
      .from("resident-documents")
      .list("tenancy-change", { limit: 10000 });
    const changed = new Set(((folders ?? []) as any[]).map((f) => String(f.name)));
    const steps = new Map(
      await Promise.all(
        (tenancies as any[])
          .filter((t) => changed.has(String(t.resident_id)))
          .map(
            async (t) =>
              [t.id, (await readRentSteps(sb, String(t.resident_id), t.id)).steps] as const,
          ),
      ),
    );

    const stays: DashStay[] = (tenancies as any[]).map((t) => ({
      id: String(t.id),
      bedId: String(t.bed_id),
      start: String(t.start_date ?? "").slice(0, 10),
      end: String(t.end_date ?? "").slice(0, 10),
      leavingOn: String(t.leaving_on ?? "").slice(0, 10),
      movedOutOn: String(t.moved_out_on ?? "").slice(0, 10),
      letWhole: !!t.let_whole,
      rent: scheduleRent.get(t.id) || invoiceRent(t),
      steps: steps.get(t.id) ?? [],
    }));

    return { rooms: dashRooms, stays };
  },
);
