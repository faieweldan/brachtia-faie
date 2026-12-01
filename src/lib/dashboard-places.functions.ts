import { createServerFn } from "@tanstack/react-start";

import type { Places } from "@/lib/dashboard-places";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The dashboard's Property filter (Dani, 1 Dec 2026): which residence each
 * unit, bed, tenancy, resident and booking is in. Its own request, so the
 * other cards' requests stay as small as they were (live's per-request budget,
 * MISTAKES-TO-AVOID 21 Oct 2026).
 *
 * A resident is where resident_placements puts them - the one lookup every
 * screen and document reads (14 Oct 2026). A booking is in the residence of
 * its stay, else the one it was made for.
 */
export const dashboardPlaces = createServerFn({ method: "GET" }).handler(
  async (): Promise<Places> => {
    // admin only: the session is checked on the server before the database is read
    const { adminDb } = await import("@/lib/admin-session.server");
    const sb = await adminDb();
    const { allRows } = await import("@/lib/all-rows");

    const [residences, units, rooms, beds, tenancies, enquiries, placed] = await Promise.all([
      allRows(() => sb.from("residences").select("id, name, slug, sort_order").order("id")),
      allRows(() => sb.from("units").select("id, residence_id").order("id")),
      allRows(() => sb.from("rooms").select("id, unit_id").order("id")),
      allRows(() => sb.from("beds").select("id, room_id").order("id")),
      allRows(() =>
        sb.from("tenancies").select("id, enquiry_id, bed_id").not("bed_id", "is", null).order("id"),
      ),
      allRows(() => sb.from("enquiries").select("id, residence_slug").order("id")),
      allRows(() => sb.rpc("resident_placements", { p_residents: null }).order("resident_id")),
    ]);

    const unit: Record<string, string> = {};
    for (const u of units as any[]) if (u.residence_id) unit[u.id] = String(u.residence_id);
    const roomUnit = new Map((rooms as any[]).map((r) => [r.id, r.unit_id]));
    const bed: Record<string, string> = {};
    for (const b of beds as any[]) {
      const at = unit[String(roomUnit.get(b.room_id) ?? "")];
      if (at) bed[b.id] = at;
    }

    const tenancy: Record<string, string> = {};
    const resident: Record<string, string> = {};
    const enquiry: Record<string, string> = {};
    for (const t of tenancies as any[]) {
      const at = bed[t.bed_id];
      if (!at) continue;
      tenancy[t.id] = at;
      if (t.enquiry_id) enquiry[t.enquiry_id] = at;
    }
    for (const p of placed as any[]) {
      const at = bed[p.bed_id];
      if (at && p.resident_id) resident[p.resident_id] = at;
    }
    const bySlug = new Map((residences as any[]).map((r) => [r.slug, String(r.id)]));
    for (const e of enquiries as any[]) {
      const at = bySlug.get(e.residence_slug);
      if (at && !enquiry[e.id]) enquiry[e.id] = at;
    }

    // only residences with rooms: a website-only page is not a property
    const used = new Set(Object.values(unit));
    return {
      residences: (residences as any[])
        .filter((r) => used.has(String(r.id)))
        .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0))
        .map((r) => ({ id: String(r.id), name: String(r.name ?? "") })),
      unit,
      bed,
      tenancy,
      resident,
      enquiry,
    };
  },
);
