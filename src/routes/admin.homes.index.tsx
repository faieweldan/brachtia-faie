import { roomName } from "@/lib/room-name";
import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";

import { listResidences } from "@/lib/admin.functions";
import { releaseBookingFor } from "@/lib/billing-client";
import {
  NO_ROOM_TYPES,
  bedRent,
  collapseSingles,
  listedAsSingle,
  ownRow,
  unitTypeNames,
  type SiteRoomType,
} from "@/lib/room-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Panel, Select, StatusPill } from "@/components/admin/ops-ui";
import { ReserveBedDialog } from "@/components/admin/ReserveBedDialog";
import { UnitGenderMark } from "@/components/admin/GenderMark";
import {
  bedBlockedBy,
  type BedRow,
  type Unit,
  type Resident,
  residentForBed,
  GENDERS,
  allBeds,
  isUnitSlot,
  roomCountFor,
  fmtDate,
  money,
  useOps,
  refreshUnits,
  type BedStatus,
  sponsorLabel,
  residentIdOf,
} from "@/lib/ops-store";
import { DateInput } from "@/components/ui/date-input";
import { klToday } from "@/lib/kl-date";
import { PERSON_LABEL, bedStays, occupiedUntil, personStatus, roomStatusOf, timingLine, timingTone, type BedStay, type PersonStatus } from "@/lib/placement";
import { universityAbbr } from "@/data/form-options";

/**
 * Which residence is open lives in the address, not in memory.
 *
 * Refreshing used to throw you back to the residence list, which is maddening
 * halfway through checking a unit. The URL survives a refresh and the back
 * button, and a link to one residence can be sent to someone else - none of
 * which a cached value would give, and there is no stale copy to go wrong.
 */
export const Route = createFileRoute("/admin/homes/")({
  component: InventoryPage,
  validateSearch: (search: Record<string, unknown>) => ({
    residence: typeof search["residence"] === "string" ? search["residence"] : "",
    // the unit to open at - how a resident's placement links straight to their bed
    ...(typeof search["unit"] === "string" && search["unit"] ? { unit: search["unit"] } : {}),
  }),
});

const STATUSES: { value: BedStatus; label: string }[] = [
  { value: "vacant", label: "Vacant" },
  { value: "held", label: "Reserved" },
  { value: "booked", label: "Booked" },
  // checked in and living there. A bed still marked "notice" is occupied too
  { value: "active", label: "Occupied" },
];

/**
 * The status pills. Vacant is also split by room, because "a free twin bed" and
 * "a free single room" are different questions - "vacant:twin" is a vacant bed
 * in a twin room.
 *
 * All three splits are listed, so they add up to Vacant. Whole-unit beds were
 * left out and their vacancies belonged to no split, which made the splits look
 * wrong against the total rather than incomplete.
 */
const PILLS: { value: string; label: string }[] = [
  { value: "vacant", label: "Vacant" },
  { value: "vacant:single", label: "Vacant single" },
  { value: "vacant:twin", label: "Vacant twin" },
  { value: "vacant:unit", label: "Vacant whole unit" },
  ...STATUSES.slice(1),
];


function UnitGenderChip({ unit, residents }: { unit: Unit; residents: Resident[] }) {
  return <UnitGenderMark unit={unit} residents={residents} empty={<span>Any</span>} />;
}

function InventoryPage() {
  const { units, residents } = useOps();
  const queryClient = useQueryClient();

  /**
   * A bed held for a booking follows the booking rule: a student who has paid
   * keeps the bed until they are moved, and an unpaid booking loses its invoice
   * along with the room. A bed with no booking behind it is simply emptied.
   */
  async function release(bed: {
    id: string;
    enquiryId?: string | undefined;
    residentId?: string | undefined;
  }) {
    if (bed.enquiryId) {
      const released = await releaseBookingFor(
        queryClient,
        bed.enquiryId,
        "This resident has paid, so the bed is kept. To move them, Reserve another bed and pick them there.",
      );
      if (!released) return;
    } else if (bed.residentId) {
      /*
       * A resident with no booking behind the bed. The paid check above reads
       * the booking, so a bed whose booking had been dropped - a move used to
       * do exactly that - fell past it to vacateBed and the student lost their
       * room. Somebody in a bed is moved, never swept.
       */
      toast.error(
        "Somebody is in this bed. To move them, Reserve another bed and pick them there.",
      );
      return;
    }
    // held by hand, nobody behind it: let go in the database, under the unit's lock (14 Oct 2026)
    const { releaseHandHold } = await import("@/lib/homes.functions");
    const res = await releaseHandHold({ data: { bedId: bed.id } });
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    await refreshUnits();
    toast.success("Bed released");
  }

  /** One unpaid booking's hold, and nobody else's - the bed row is not touched (10 Oct 2026). */
  async function releaseHold(enquiryId: string) {
    const released = await releaseBookingFor(
      queryClient,
      enquiryId,
      "This booking has paid, so its room is kept. Change its room from the booking instead.",
    );
    if (!released) return;
    await refreshUnits();
    toast.success("Hold released");
  }
  // the price list lives in Website; inventory quotes it rather than keeping
  // its own copy
  // booked check-in days - arriving on the booked day is not overdue (10 Oct 2026)
  const checkInDays = useQuery({
    queryKey: ["admin", "check-in-days"],
    queryFn: async () => (await import("@/lib/admin.functions")).listCheckInDays(),
  });
  // the rent each resident agreed (their rent terms, else their booking's invoice) - the
  // bed's list price is only for an empty bed (Dani, 22 Oct 2026: MARA RM360 showed RM500)
  const agreed = useQuery({
    queryKey: ["tenancy-dates"],
    queryFn: async () => (await import("@/lib/rental-schedule.functions")).tenancyDatesByResident(),
  });
  const { data: site } = useQuery({
    queryKey: ["admin", "residences"],
    queryFn: () => listResidences(),
  });
  const roomTypes = (site as { rooms?: SiteRoomType[] } | undefined)?.rooms ?? NO_ROOM_TYPES;
  const [reserving, setReserving] = useState<(BedRow & { asSingle: boolean }) | null>(null);
  const [q, setQ] = useState("");
  const { residence, unit: focusUnit } = Route.useSearch();
  const navigate = useNavigate();
  const setResidence = (v: string) =>
    void navigate({ to: "/admin/homes", search: { residence: v } });
  const [block, setBlock] = useState("");
  const [unitType, setUnitType] = useState("");
  const [letter, setLetter] = useState("");
  const [occupancy, setOccupancy] = useState("");
  const [gender, setGender] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});

  /**
   * The unit types this residence has, as Website describes them.
   *
   * The filter used to list four names written in the code. It now offers what
   * is actually configured, and matches on the number of bedrooms so an
   * imported "3-bedroom" is still found by "3-Bedroom Apartment".
   */
  const unitTypeOptions = useMemo(() => {
    const residenceId = units.find((u) => u.residenceName === residence)?.residenceId;
    const list = residenceId ? roomTypes.filter((r) => r.residence_id === residenceId) : roomTypes;
    return unitTypeNames(list).sort();
  }, [units, residence, roomTypes]);

  const blockOptions = useMemo(
    () => Array.from(new Set(units.map((u) => u.block).filter(Boolean))),
    [units],
  );
  const letterOptions = useMemo(
    () => Array.from(new Set(units.flatMap((u) => u.rooms.map((r) => r.letter)).filter(Boolean))),
    [units],
  );

  const rows = useMemo(() => {
    return allBeds(units).filter(({ unit, room, bed }) => {
      if (!ownRow(bed, room)) return false;
      if (residence && unit.residenceName !== residence) return false;
      if (block && unit.block !== block) return false;
      // an imported "3-bedroom" and a configured "3-Bedroom Apartment" are the
      // same thing, so they are compared by how many bedrooms they have
      if (unitType && roomCountFor(unit.unitType) !== roomCountFor(unitType)) return false;
      if (letter && room.letter !== letter) return false;
      if (occupancy && room.occupancy !== occupancy) return false;
      if (gender && unit.gender !== gender) return false;
      const [wantStatus, wantOccupancy] = status.split(":");
      if (wantStatus && roomStatusOf(bed) !== wantStatus) return false;
      // a line the whole-unit letting (or a let room) holds is not for sale
      if (wantStatus === "vacant" && bedBlockedBy(unit, room, bed)) return false;
      // Vacant single lists every Single row, empty twin rooms offered whole too (24 Nov 2026)
      if (wantOccupancy === "single") {
        if (!listedAsSingle(room, roomTypes)) return false;
      } else if (wantOccupancy && room.occupancy !== wantOccupancy) return false;
      if (from && occupiedUntil(bed) && occupiedUntil(bed)! < from) return false;
      if (to && bed.tenancyStart && bed.tenancyStart > to) return false;
      if (q) {
        // the people still to come are searched too - typing Aisha finds her room
        const later = (bed.upcoming ?? [])
          .map((u) => `${u.name} ${u.code ?? ""} ${u.reference ?? ""}`)
          .join(" ");
        const who = residentForBed(residents, bed);
        const hay =
          `${unit.code} ${unit.unitNo} room ${room.letter} ${bed.label} ${bed.residentName ?? ""} ${bed.holdFor ?? ""} ${later} ${
            who ? `${who.residentCode} ${who.quickbooksId} ${who.email} ${who.mobile}` : ""
          } ${bed.status === "vacant" ? "" : (bed.university ?? "")}`.toLowerCase();
        // every word typed, in any order: "b-08-05 aisha" works
        if (q.toLowerCase().split(/\s+/).filter(Boolean).some((w) => !hay.includes(w))) return false;
      }
      return true;
    });
  }, [units, residents, residence, block, unitType, letter, occupancy, gender, status, from, to, q]);

  const grouped = useMemo(() => {
    const map = new Map<string, typeof rows>();
    for (const r of rows) {
      const arr = map.get(r.unit.id) ?? [];
      arr.push(r);
      map.set(r.unit.id, arr);
    }
    return Array.from(map.entries());
  }, [rows]);

  /**
   * Arriving from a resident's placement: open where their unit is.
   *
   * The router puts a new page at the top once it has drawn, so a scroll made
   * straight away is undone - it waits a moment, then jumps (no animation to be
   * interrupted). Once per unit, so working on the page does not keep pulling it back.
   */
  const scrolledTo = useRef("");
  const focusDrawn = grouped.some(([unitId]) => unitId === focusUnit);
  useEffect(() => {
    if (!focusUnit || !focusDrawn || scrolledTo.current === focusUnit) return;
    const timer = window.setTimeout(() => {
      document.getElementById(`unit-${focusUnit}`)?.scrollIntoView({ block: "center" });
      scrolledTo.current = focusUnit;
    }, 150);
    return () => window.clearTimeout(timer);
  }, [focusUnit, focusDrawn]);

  // the pills count the residence being looked at, not every bed Brachtia owns
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const { unit, room, bed } of allBeds(units)) {
      if (residence && unit.residenceName !== residence) continue;
      // the whole-unit line is not one more bed: it counts only as a whole unit
      // free to sell (22 Oct 2026), and a bed the whole-unit letting holds is not vacant
      const blocked = bedBlockedBy(unit, room, bed);
      if (isUnitSlot(room)) {
        if (roomStatusOf(bed) === "vacant" && !blocked) c["vacant:unit"] = (c["vacant:unit"] ?? 0) + 1;
        else if (roomStatusOf(bed) !== "vacant") c[roomStatusOf(bed)] = (c[roomStatusOf(bed)] ?? 0) + 1;
        continue;
      }
      // a Sold as single bed is part of its room-mate's row, so it is not counted again
      if (!ownRow(bed, room)) continue;
      c["all"] = (c["all"] ?? 0) + 1;
      if (blocked) continue;
      // an empty bed with a stay coming counts as Reserved or Booked, not Vacant
      const s = roomStatusOf(bed);
      c[s] = (c[s] ?? 0) + 1;
      // Vacant twin counts free twin beds; Vacant single counts Single rows - a
      // single room, or an empty twin room offered whole, once (its first bed).
      // An empty twin room is in both, as it can be sold either way (24 Nov 2026)
      if (s !== "vacant") continue;
      const key = `vacant:${room.occupancy}`;
      if (key === "vacant:twin") c[key] = (c[key] ?? 0) + 1;
      if (listedAsSingle(room, roomTypes) && bed.id === room.beds[0]?.id) {
        c["vacant:single"] = (c["vacant:single"] ?? 0) + 1;
      }
    }
    return c;
  }, [units, residence, roomTypes]);

  /**
   * One card per residence, with what is in it.
   *
   * Inventory used to open on every bed Brachtia owns, with a residence filter
   * buried among seven others. With two residences that was already hard to
   * read; with ten it would be useless. A residence is the first thing anyone
   * has in mind ("what is free at The Arc?"), so it is the first thing asked.
   */
  const residenceCards = useMemo(() => {
    const map = new Map<string, { units: number; beds: number; vacant: number }>();
    for (const unit of units) {
      const name = unit.residenceName || "Unnamed residence";
      const card = map.get(name) ?? { units: 0, beds: 0, vacant: 0 };
      card.units += 1;
      for (const room of unit.rooms) {
        for (const bed of room.beds) {
          if (bedBlockedBy(unit, room, bed)) continue;
          card.beds += 1;
          if (bed.status === "vacant") card.vacant += 1;
        }
      }
      map.set(name, card);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [units]);

  if (units.length === 0) {
    return (
      <EmptyState
        icon={Building2}
        title="No inventory yet"
        hint="Set up your first unit and its rooms — beds appear here with their occupancy and tenancy status."
        action={
          <Button asChild size="sm">
            <Link to="/admin/homes/units">Go to unit setup</Link>
          </Button>
        }
      />
    );
  }

  // nothing picked yet: choose a residence before looking at any bed
  if (!residence) {
    return (
      <div className="space-y-3">
        {residenceCards.map(([name, c]) => (
          <button
            key={name}
            type="button"
            onClick={() => setResidence(name)}
            className="flex w-full items-center gap-3 rounded-2xl border border-border bg-card px-4 py-4 text-left transition-colors hover:border-brand-deep"
          >
            <Building2 className="size-5 shrink-0 text-brand-deep" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-brand-deep">{name}</p>
              <p className="text-xs text-muted-foreground">
                {c.units} unit{c.units === 1 ? "" : "s"} · {c.beds} bed{c.beds === 1 ? "" : "s"} ·{" "}
                {c.vacant} vacant
              </p>
            </div>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <button
        type="button"
        onClick={() => setResidence("")}
        className="flex items-center gap-1.5 text-sm font-medium text-brand-deep hover:underline"
      >
        <ChevronLeft className="size-4" /> All residences
      </button>
      <h2 className="text-lg font-bold text-brand-deep">{residence}</h2>

      <div className="flex flex-wrap gap-2">
        {/* the way back to everything, without hunting for the pressed pill */}
        <button
          type="button"
          onClick={() => setStatus("")}
          className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
            status === "" ? "border-brand-deep bg-brand-deep text-white" : "border-border bg-card"
          }`}
        >
          All · {counts["all"] ?? 0}
        </button>
        {PILLS.map((s) => (
          <button
            key={s.value}
            type="button"
            onClick={() => setStatus(status === s.value ? "" : s.value)}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
              status === s.value
                ? "border-brand-deep bg-brand-deep text-white"
                : "border-border bg-card"
            }`}
          >
            {s.label} · {counts[s.value] ?? 0}
          </button>
        ))}
      </div>

      <Panel>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <div className="space-y-1.5">
            <p className="text-xs text-muted-foreground">Search</p>
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Unit, room, resident…"
            />
          </div>
          <Select
            label="Block / floor"
            value={block}
            onChange={setBlock}
            options={blockOptions}
            placeholder="All"
          />
          <Select
            label="Unit type"
            value={unitType}
            onChange={setUnitType}
            options={unitTypeOptions}
            placeholder="All"
          />
          <Select
            label="Room"
            value={letter}
            onChange={setLetter}
            options={letterOptions}
            placeholder="All"
          />
          <Select
            label="Occupancy"
            value={occupancy}
            onChange={setOccupancy}
            options={[
              { value: "single", label: "Single" },
              { value: "twin", label: "Twin" },
            ]}
            placeholder="All"
          />
          <Select
            label="Gender"
            value={gender}
            onChange={setGender}
            options={GENDERS}
            placeholder="All"
          />
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">Available from</p>
              <DateInput value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">to</p>
              <DateInput value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
          </div>
        </div>
      </Panel>

      <div className="space-y-3">
        {grouped.length === 0 ? (
          <EmptyState title="No beds match these filters" hint="Try clearing a filter." />
        ) : null}
        {grouped.map(([unitId, unitRows]) => {
          const unit = unitRows[0]!.unit;
          // a line that cannot be sold is not shown (Dani, 22 Oct 2026): the Whole
          // unit line only when it is let or every bed is free; a let whole unit hides its rooms
          const sellable = unitRows.filter(({ unit: u, room, bed }) => !bedBlockedBy(u, room, bed));
          // the Whole unit line only once somebody has it - it is sold from the booking's room picker
          const shown = sellable.filter(({ room, bed }) => !isUnitSlot(room) || roomStatusOf(bed) !== "vacant");
          const expanded = open[unitId] !== false;
          return (
            <div
              key={unitId}
              id={`unit-${unitId}`}
              className={`overflow-hidden rounded-2xl border bg-card ${
                unitId === focusUnit ? "border-brand ring-2 ring-brand/30" : "border-border"
              }`}
            >
              <button
                type="button"
                onClick={() => setOpen((o) => ({ ...o, [unitId]: !expanded }))}
                className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left"
              >
                {expanded ? (
                  <ChevronDown className="size-4" />
                ) : (
                  <ChevronRight className="size-4" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-brand-deep">
                    {/* the residence is named at the top of the page */}
                    {unit.unitNo}
                  </p>
                  <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                    <span className="truncate">
                      {/* block and floor are already in the unit number above */}
                      {unit.code} · {unit.unitType} ·
                    </span>
                    <UnitGenderChip unit={unit} residents={residents} />
                  </p>
                </div>
                <span className="text-xs text-muted-foreground">
                  {shown.some((r) => isUnitSlot(r.room))
                    ? "Let whole"
                    : `${sellable.filter((r) => !isUnitSlot(r.room)).length} beds`}
                </span>
              </button>

              {expanded ? (
                <div className="overflow-x-auto border-t border-border">
                  <table className="w-full min-w-[900px] text-sm">
                    <thead className="bg-muted text-left text-xs text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2 font-medium">Room</th>
                        <th className="px-4 py-2 font-medium">Bed</th>
                        <th className="px-4 py-2 font-medium">Inventory status</th>
                        <th className="px-4 py-2 font-medium">Resident</th>
                        <th className="px-4 py-2 font-medium">University</th>
                        <th className="px-4 py-2 font-medium">Sponsor</th>
                        <th className="px-4 py-2 font-medium">Tenancy</th>
                        <th className="px-4 py-2 font-medium">Rent</th>
                        <th className="px-4 py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {collapseSingles(shown, roomTypes).map(({ room, bed, asSingle }) => (
                        <BedLine
                          key={bed.id}
                          unit={unit}
                          room={room}
                          bed={bed}
                          asSingle={asSingle}
                          residents={residents}
                          rent={bedRent(roomTypes, unit, room, bed, asSingle)}
                          onReserve={() => setReserving({ unit, room, bed, asSingle })}
                          onRelease={() => void release(bed)}
                          onReleaseHold={(enquiryId) => void releaseHold(enquiryId)}
                          checkInDays={checkInDays.data}
                          agreedRent={agreed.data}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <p className="text-xs text-muted-foreground">
        {residents.length} resident{residents.length === 1 ? "" : "s"} on record.
      </p>
      {reserving ? (
        <ReserveBedDialog
          open
          onOpenChange={(v) => !v && setReserving(null)}
          unit={reserving.unit}
          room={reserving.room}
          bed={reserving.bed}
          residents={residents}
          units={units}
          asSingle={reserving.asSingle}
          // a new stay is priced from Settings -> Website, never the rent of whoever is on the bed (16 Nov 2026)
          singleRent={bedRent(roomTypes, reserving.unit, reserving.room, {}, true)}
          twinRent={bedRent(roomTypes, reserving.unit, reserving.room, {}, false)}
        />
      ) : null}
    </div>
  );
}

/* ---------------- one bed: who is in it, and who comes next ---------------- */

/** One person's line in a bed's row - the bed's own, or a stay still to come. */
type Stay = BedStay & { rent: number };

/**
 * A bed's row (Dani, 9 Oct 2026). One physical row, however many people are
 * booked into it; each person is a block, and every column stacks its blocks
 * in the same order, two lines each, so they line up across the row.
 *
 * What goes where, so nothing is said twice:
 *   Inventory status  the ROOM - it follows whoever is in it physically
 *   Resident          who, their ID; a later stay also shows its own status
 *                     pill and links its booking
 *   Tenancy           the dates, and under them the timing - Upcoming,
 *                     Current, Checkout overdue - because timing is a date
 *                     fact, not a place
 */
function BedLine({
  unit,
  room,
  bed,
  asSingle,
  residents,
  rent,
  onReserve,
  onRelease,
  onReleaseHold,
  checkInDays,
  agreedRent,
}: {
  unit: Unit;
  room: BedRow["room"];
  bed: BedRow["bed"];
  asSingle: boolean;
  residents: Resident[];
  rent: number;
  onReserve: () => void;
  onRelease: () => void;
  onReleaseHold: (enquiryId: string) => void;
  checkInDays?: Record<string, string> | undefined;
  agreedRent?: Record<string, { rent: number }> | undefined;
}) {
  const today = klToday();
  // who is on the bed, and when - the shared reader (placement.ts bedStays)
  const stays: Stay[] = bedStays(bed, residents).map((st) => ({
    ...st,
    rent: (st.residentId && agreedRent?.[st.residentId]?.rent) || (st.key === "now" ? rent : st.rent || rent),
  }));

  // the room's own status: whoever is physically in it decides
  const roomStatus = roomStatusOf(bed);
  // the whole unit's one bed is the unit itself - "Whole unit" says it all
  const bedText = isUnitSlot(room) ? "—" : asSingle ? "Single" : bed.label;

  /** a column's blocks, stacked: the bed's own first, then each later stay under a hairline */
  const col = (render: (s: Stay) => React.ReactNode) =>
    stays.length ? (
      stays.map((st, i) => (
        <div
          key={st.key}
          className={`min-h-[2.6rem] ${i ? "mt-2 border-t border-dashed border-border pt-2" : ""}`}
        >
          {render(st)}
        </div>
      ))
    ) : (
      <span className="text-muted-foreground">—</span>
    );

  // the bed's own booking, for a resident who has not checked in yet - moved from there

  return (
    <tr className="align-top">
      <td className="px-4 py-2 font-medium">{roomName(room.letter)}</td>
      {/* every column stacks one block per person, so a later stay reads across one line (Dani, 10 Oct 2026) */}
      <td className="px-4 py-2">{stays.length ? col(() => bedText) : bedText}</td>
      <td className="px-4 py-2">
        {stays.length ? (
          col((st) =>
            st === stays[0] ? (
              // the first block is the room's own status - whoever is in it decides
              <StatusPill status={roomStatus} label={roomStatus === "active" ? "Occupied" : undefined} />
            ) : (
              <StatusPill status={st.status} label={PERSON_LABEL[st.status]} />
            ),
          )
        ) : (
          <StatusPill status={roomStatus} />
        )}
        {/* no "till": hold_until carries the move-in date, not an expiry - there is
            no hold-expiry rule (9 Oct 2026). When they arrive is said under the dates */}
      </td>
      <td className="px-4 py-2">
        {col((st) => (
          <>
            {st.residentId ? (
              <Link
                to="/admin/residents/$id"
                params={{ id: st.residentId }}
                className="text-brand-deep underline-offset-2 hover:underline"
              >
                {st.later ? <span className="text-muted-foreground">Next · </span> : null}
                {st.name}
              </Link>
            ) : (
              <span>
                {st.later ? <span className="text-muted-foreground">Next · </span> : null}
                {st.name}
              </span>
            )}
            <span className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
              {st.code ? <span>{st.code}</span> : null}
            </span>
          </>
        ))}
      </td>
      <td className="px-4 py-2 text-muted-foreground">{col((st) => st.university || "—")}</td>
      <td className="px-4 py-2 text-muted-foreground">{col((st) => st.sponsor || "—")}</td>
      <td className="px-4 py-2 text-muted-foreground">
        {col((st) => {
          const when = timingLine(st.status, st.start, st.end, today, st.residentId ? checkInDays?.[st.residentId] : undefined, st.leavingOn);
          return (
            <>
              <span className="whitespace-nowrap">
                {st.start ? `${fmtDate(st.start)} → ${fmtDate(st.end)}` : "—"}
              </span>
              {when ? (
                <span className={`block text-xs ${timingTone(when)}`}>
                  {when}
                </span>
              ) : null}
            </>
          );
        })}
      </td>
      <td className="px-4 py-2">{stays.length ? col((st) => money(st.rent)) : money(rent)}</td>
      <td className="px-4 py-2 text-right">
        {/* an empty bed has nobody to act on - only Reserve, no "—" placeholder */}
        {stays.length > 0 && col((st) =>
          /*
           * One action per person (10 Oct 2026): an unpaid hold is released on
           * its own; a booked stay not moved into changes room from its booking;
           * the person living here is checked out, not released.
           */
          st.status === "held" && st.enquiryId ? (
            <Button size="sm" variant="ghost" onClick={() => onReleaseHold(st.enquiryId!)}>
              Release
            </Button>
          ) : st.status === "booked" && st.enquiryId ? (
            <Button size="sm" variant="outline" asChild>
              <Link
                to="/admin/bookings/$id"
                params={{ id: st.enquiryId }}
                hash="booking-room"
                title={`Move ${st.name} to another room`}
              >
                Change room
              </Link>
            </Button>
          ) : st.key === "now" ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={roomStatus === "active"}
              title={roomStatus === "active" ? "Someone lives here - end their tenancy to free the bed" : undefined}
              onClick={onRelease}
            >
              Release
            </Button>
          ) : null,
        )}
        {/* only a bed nobody is in or coming to - later stays are booked from the
            booking, where the dates are (Dani, 10 Oct 2026) */}
        {!stays.length ? (
          <Button size="sm" variant="outline" onClick={onReserve}>
            Reserve
          </Button>
        ) : null}
      </td>
    </tr>
  );
}
