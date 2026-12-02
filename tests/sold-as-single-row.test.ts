import { describe, expect, test } from "bun:test";
import { collapseSingles, ownRow } from "@/lib/room-types";
import { bedsForPeople, roomShapeLabel, soldBedLabel } from "@/lib/placement";
import type { BedRow } from "@/lib/ops-store";

/*
 * A twin room let whole: Ali in Twin 1, Twin 2 marked "Sold as single".
 * On live (24 Nov 2026) the mark showed alone under Reserved - 60 of 66 rows,
 * no name, with a Release button. It is part of Ali's row, everywhere.
 */
const ali = { id: "b1", label: "Twin 1", status: "active", residentName: "Ali" };
const mark = { id: "b2", label: "Twin 2", status: "held", holdFor: "Sold as single" };
const room = { id: "r1", letter: "A", occupancy: "twin", beds: [ali, mark] };
const unit = { id: "u1", rooms: [room] };
const row = (bed: object) => ({ unit, room, bed }) as unknown as BedRow;

describe("Sold as single is part of its room-mate's row", () => {
  test("the mark is never a row of its own", () => {
    expect(ownRow(mark as never, room as never)).toBe(false);
    expect(ownRow(ali as never, room as never)).toBe(true);
  });

  test("Occupied (mark filtered out): Ali is still one Single row", () => {
    const out = collapseSingles([row(ali)], []);
    expect(out).toHaveLength(1);
    expect(out[0]!.bed.id).toBe("b1");
    expect(out[0]!.asSingle).toBe(true);
  });

  test("All (both beds): one Single row, Ali's", () => {
    const out = collapseSingles([row(ali), row(mark)], []);
    expect(out.map((r) => [r.bed.id, r.asSingle])).toEqual([["b1", true]]);
  });
});

/*
 * Moayed, B-09-01 Room A (2 Dec 2026): his tenancy has the room whole (TA says
 * Single, RM1,200) but Twin 2 had no mark. The record decides, not the mark.
 */
describe("The tenancy's let whole is the record; the mark only a fallback", () => {
  const moayed = { id: "m1", label: "Twin 1", status: "active", residentId: "r-m", letWhole: true };
  const empty = { id: "m2", label: "Twin 2", status: "vacant" };
  const whole = { id: "r2", letter: "A", occupancy: "twin", beds: [moayed, empty] };

  test("his bed reads Single, the room Single (whole room)", () => {
    expect(soldBedLabel(whole, moayed)).toBe("Single");
    expect(roomShapeLabel(whole)).toBe("Single (whole room)");
  });

  test("Twin 2 is the other half: no row, no Reserve", () => {
    expect(ownRow(empty as never, whole as never)).toBe(false);
    expect(bedsForPeople(whole).map((b) => b.id)).toEqual(["m1"]);
  });

  test("a twin tenancy (let whole false) beats a stale mark", () => {
    const twin = { ...moayed, letWhole: false };
    const stale = { id: "m2", label: "Twin 2", holdFor: "Sold as single" };
    expect(soldBedLabel({ occupancy: "twin", beds: [twin, stale] }, twin)).toBe("Twin 1");
  });
});
