import { CHECKOUT_TYPES, type CheckoutType } from "@/lib/checkout-types";
import { addMonths } from "@/lib/dashboard-money";
import { inRoomOn, monthRow, monthsEnding } from "@/lib/dashboard-occupancy";
import type { PlaceKeys } from "@/lib/dashboard-places";

/**
 * Bookings & Tenancies on the dashboard (Dani's mock, 1 Dec 2026). The sums
 * live here, apart from the database, so they are tested on their own.
 */

/** One stay on a bed, with what has been decided about its end. */
export type TenancyStay = PlaceKeys & {
  id: string;
  start: string;
  /** the contract's end now - moved by a renewal or extension once it takes effect */
  end: string;
  /** the contract's end before any renewal or extension: the month it was due to expire */
  firstEnd: string;
  leavingOn: string;
  movedOutOn: string;
  /** a renewal or extension made in Update Tenancy, not cancelled */
  stayingOn: boolean;
  /** a checkout statement has been started for it */
  checkoutStarted: boolean;
};

/** A resident who arrived: a check-in completed, or a migrated resident's start. */
export type Arrival = PlaceKeys & { on: string };

/** A checkout, by its kind and the day the resident leaves. */
export type Checkout = PlaceKeys & { type: CheckoutType; on: string };

/** A booking made on the website - duplicates already left out. */
export type Enquiry = PlaceKeys & { createdOn: string; feePaidOn: string };

const inMonth = (day: string, key: string) => !!day && day.slice(0, 7) === key;

/** Active tenancies: residents in their room today - the same rule as Occupied spaces. */
export const activeTenancies = (stays: TenancyStay[], today: string) =>
  stays.filter((s) => inRoomOn(s, today)).length;

/** Why tenancies end: the month's checkouts, by kind. */
export function endReasons(checkouts: Checkout[], key: string) {
  const out = Object.fromEntries(CHECKOUT_TYPES.map((t) => [t, 0])) as Record<CheckoutType, number>;
  for (const c of checkouts) if (inMonth(c.on, key)) out[c.type] += 1;
  return out;
}

/**
 * What happens to a tenancy due to expire: renewed (or extended) in Update
 * Tenancy, checkout confirmed (a statement started, or a leaving or move-out
 * date set), or not decided yet.
 */
export const expiryOutcome = (s: TenancyStay) =>
  s.stayingOn
    ? "renewed"
    : s.checkoutStarted || s.leavingOn || s.movedOutOn
      ? "checkout"
      : "pending";

/** Tenancy expiry outcomes: the tenancies whose contract was due to end in the month. */
export function expiryOutcomes(stays: TenancyStay[], key: string) {
  const due = stays.filter((s) => inMonth(s.firstEnd, key));
  const count = (o: string) => due.filter((s) => expiryOutcome(s) === o).length;
  return {
    expiring: due.length,
    renewed: count("renewed"),
    checkout: count("checkout"),
    pending: count("pending"),
  };
}

export type FunnelSpan = "monthly" | "ytd" | "annual";

export const FUNNEL_SPANS: { value: FunnelSpan; label: string }[] = [
  { value: "monthly", label: "Monthly" },
  { value: "ytd", label: "YTD" },
  { value: "annual", label: "Annual" },
];

/** The months a funnel span covers, ending with `key`: the month, January to it, or the 12 to it. */
export function funnelMonths(key: string, span: FunnelSpan) {
  const count = span === "monthly" ? 1 : span === "ytd" ? Number(key.slice(5, 7)) : 12;
  return monthsEnding(key, count).map((m) => m.key);
}

/**
 * Enquiries to check-ins, as a cohort: the bookings made in the months, how
 * many of them paid the booking fee, and how many of those have checked in -
 * whenever that happened.
 */
export function funnel(enquiries: Enquiry[], arrivals: Arrival[], months: string[]) {
  const arrived = new Set(arrivals.flatMap((a) => [a.residentId, a.enquiryId]).filter(Boolean));
  const made = enquiries.filter((e) => months.includes(e.createdOn.slice(0, 7)));
  const booked = made.filter((e) => e.feePaidOn);
  return {
    enquiries: made.length,
    booked: booked.length,
    checkedIn: booked.filter((e) => arrived.has(e.enquiryId) || arrived.has(e.residentId)).length,
  };
}

/** The funnel for each of the 12 months to `key` - the 12-month trend. */
export const funnelTrend = (enquiries: Enquiry[], arrivals: Arrival[], key: string) =>
  monthsEnding(key, 12).map((m) => ({ ...m, ...funnel(enquiries, arrivals, [m.key]) }));

/** Expiry outcomes for each of the 12 months to `key` - the monthly trend. */
export const expiryTrend = (stays: TenancyStay[], key: string) =>
  monthsEnding(key, 12).map((m) => ({ ...m, ...expiryOutcomes(stays, m.key) }));

/**
 * Tenancy movement, January to the month `key`: per month the tenancies due to
 * expire and renewed, the move-ins the contracts schedule (start dates), the
 * residents who arrived and who moved out, and the net of the two.
 */
export function tenancyMovement(stays: TenancyStay[], arrivals: Arrival[], key: string) {
  const months = Array.from({ length: Number(key.slice(5, 7)) }, (_, n) =>
    monthRow(addMonths(`${key.slice(0, 4)}-01`, n)),
  );
  return months.map((m) => {
    const out = expiryOutcomes(stays, m.key);
    const moveIns = arrivals.filter((a) => inMonth(a.on, m.key)).length;
    const moveOuts = stays.filter((s) => inMonth(s.movedOutOn, m.key)).length;
    return {
      ...m,
      expiring: out.expiring,
      renewed: out.renewed,
      scheduled: stays.filter((s) => inMonth(s.start, m.key)).length,
      moveIns,
      moveOuts,
      net: moveIns - moveOuts,
    };
  });
}
