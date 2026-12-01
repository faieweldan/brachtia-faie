import type { PlaceKeys } from "@/lib/dashboard-places";
import {
  addMonths,
  bucketLabel,
  paidByInvoice,
  type DashInvoice,
  type DashPayment,
} from "@/lib/dashboard-money";
import { occupiedUntil } from "@/lib/placement";
import { stayRent, type RentStep } from "@/lib/rental-schedule";

/**
 * The dashboard's two monthly charts (Dani, 1 Dec 2026): Occupancy & rental
 * income, and Rent & payments. The sums live here, apart from the database,
 * so they are tested on their own and both charts read one "rent for the month".
 */

/** A room in an active unit, with how many beds it has (a twin has two). */
export type DashRoom = PlaceKeys & { letter: string; beds: number };

/** One resident's stay on a bed, with the rent agreed for it. */
export type DashStay = PlaceKeys & {
  id: string;
  start: string;
  /** the contract's last day - "" when open */
  end: string;
  /** the day they said they leave (planned) */
  leavingOn: string;
  /** the day they handed the room back (done) */
  movedOutOn: string;
  /** a twin room let whole as one single: one space, not two */
  letWhole: boolean;
  /** the monthly rent - the rent terms', else the move-in invoice's */
  rent: number;
  /** rent changes, each from its own day (a room change, a renewal rate) */
  steps: RentStep[];
};

export type Period = "year" | "6" | "3";

export const PERIODS: { value: Period; label: (year: string) => string }[] = [
  { value: "year", label: (y) => `Jan–now ${y}` },
  { value: "6", label: () => "Last 6 months" },
  { value: "3", label: () => "Last 3 months" },
];

const r2 = (n: number) => Math.round(n * 100) / 100;

/** "2026-02" -> its first and last day. */
export function monthBounds(key: string) {
  const [y, m] = key.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: `${key}-01`, last: `${key}-${String(last).padStart(2, "0")}` };
}

/** A month as a chart reads it: "2026-02", "Feb", "February 2026". */
export const monthRow = (key: string) => ({
  key,
  label: bucketLabel(key).split(" ")[0]!,
  title: bucketLabel(key, true),
});

/** `count` months, oldest first, ending with the month `last`. */
export const monthsEnding = (last: string, count: number) =>
  Array.from({ length: count }, (_, n) => monthRow(addMonths(last, n - count + 1)));

/** The months a chart shows, oldest first, up to this month: this year, or the last 6 or 3. */
export function monthsFor(today: string, period: Period) {
  const count = period === "year" ? Number(today.slice(5, 7)) : Number(period);
  return monthsEnding(today.slice(0, 7), count);
}

/**
 * Max spaces: every bed in an active unit - a twin room two, a single room one.
 * A "Unit" slot is a way of selling a whole unit, not a bed of its own, so it
 * is not counted.
 */
export const maxSpaces = (rooms: DashRoom[]) =>
  rooms.filter((r) => r.letter.toLowerCase() !== "unit").reduce((n, r) => n + r.beds, 0);

type StayDates = Pick<DashStay, "start" | "end" | "leavingOn" | "movedOutOn">;

/** The last day the resident is in the room: the contract's end, the day they leave, or the day they moved out - the earliest. */
export function livedUntil(stay: StayDates) {
  const planned = occupiedUntil({ tenancyEnd: stay.end, leavingOn: stay.leavingOn });
  const moved = stay.movedOutOn;
  if (!planned) return moved;
  return moved && moved < planned ? moved : planned;
}

/** The rent for the days of [from, to] the stay covers, until `until` ("" = open). Day by day, as the invoices price it. */
function rentWithin(stay: DashStay, from: string, to: string, until: string) {
  if (!stay.start) return 0;
  const a = stay.start > from ? stay.start : from;
  const b = until && until < to ? until : to;
  return stayRent(a, b, stay.rent, stay.steps);
}

/** In their room that day - an occupied space, an active tenancy. */
export const inRoomOn = (stay: StayDates, day: string) => {
  const until = livedUntil(stay);
  return !!stay.start && stay.start <= day && (!until || until >= day);
};

/**
 * Occupancy & rental income, month by month. Spaces are counted on the
 * month's last day - today for this month - so nobody counts twice in a month:
 *   ready      max spaces, less one for each twin room let whole that day
 *   occupied   residents in a room that day; a twin let whole is one
 *   rent       the rent for the days residents were in their rooms
 */
export function occupancyByMonth(
  rooms: DashRoom[],
  stays: DashStay[],
  today: string,
  period: Period = "year",
) {
  const max = maxSpaces(rooms);
  return monthsFor(today, period).map((mo) => {
    const { first, last } = monthBounds(mo.key);
    const day = last < today ? last : today;
    const inRoom = stays.filter((s) => inRoomOn(s, day));
    const ready = max - inRoom.filter((s) => s.letWhole).length;
    return {
      ...mo,
      max,
      ready,
      occupied: inRoom.length,
      rent: rentForMonth(stays, first, last),
    };
  });
}

/** Rent for the month: income from rooms lived in - each stay to the day its resident left. */
function rentForMonth(stays: DashStay[], first: string, last: string) {
  return r2(stays.reduce((n, s) => n + rentWithin(s, first, last, livedUntil(s) ?? ""), 0));
}

/**
 * Rent & payments, month by month:
 *   rent        rent for the month (as occupancyByMonth)
 *   confirmed   the rent the contracts give the month - start to end date, an
 *               early leaver counted to their contract's end
 *   billed      rental invoices due that month
 *   paid        what has come in on those same invoices, whenever it came
 * Rent paid ahead on the initial payment is not a rental invoice, so it is in
 * neither billed nor paid - as in Collections.
 */
export function rentAndPayments(
  stays: DashStay[],
  invoices: DashInvoice[],
  payments: DashPayment[],
  today: string,
  period: Period = "year",
) {
  const paid = paidByInvoice(payments);
  const rental = invoices.filter((i) => i.type === "rental" && !i.scheduled);
  return monthsFor(today, period).map((mo) => {
    const { first, last } = monthBounds(mo.key);
    const due = rental.filter((i) => i.dueDate.slice(0, 7) === mo.key);
    return {
      ...mo,
      rent: rentForMonth(stays, first, last),
      confirmed: r2(stays.reduce((n, s) => n + rentWithin(s, first, last, s.end), 0)),
      billed: r2(due.reduce((n, i) => n + i.total, 0)),
      paid: r2(due.reduce((n, i) => n + Math.min(i.total, Math.max(0, paid.get(i.id) ?? 0)), 0)),
    };
  });
}

/** A part as a percentage of a whole, to one decimal - "—" when there is nothing to divide by. */
export const rate = (part: number, whole: number) =>
  whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—";
