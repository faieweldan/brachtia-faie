import { describe, expect, test } from "bun:test";
import {
  activeTenancies,
  endReasons,
  expiryOutcomes,
  funnel,
  funnelMonths,
  tenancyMovement,
  type TenancyStay,
} from "../src/lib/dashboard-tenancies";
import { inResidence, moneyIn, type Places } from "../src/lib/dashboard-places";

// Bookings & Tenancies and the Property filter (1 Dec 2026)
const stay = (over: Partial<TenancyStay>): TenancyStay => ({
  id: "s",
  start: "2026-01-01",
  end: "2026-11-30",
  firstEnd: "2026-11-30",
  leavingOn: "",
  movedOutOn: "",
  stayingOn: false,
  checkoutStarted: false,
  ...over,
});

describe("active tenancies", () => {
  test("residents in their room today - not before their start, not after they moved out", () => {
    const stays = [
      stay({ id: "in" }),
      stay({ id: "later", start: "2026-12-01" }),
      stay({ id: "gone", movedOutOn: "2026-09-30" }),
      stay({ id: "ended", end: "2026-10-31", firstEnd: "2026-10-31" }),
    ];
    expect(activeTenancies(stays, "2026-11-15")).toBe(1);
  });
});

describe("why tenancies end", () => {
  test("the month's checkouts, by kind", () => {
    const r = endReasons(
      [
        { type: "end_of_tenancy", on: "2026-11-30" },
        { type: "early_termination", on: "2026-11-02" },
        { type: "cancellation", on: "2026-10-01" }, // another month
      ],
      "2026-11",
    );
    expect(r).toEqual({ cancellation: 0, early_termination: 1, end_of_tenancy: 1 });
  });
});

describe("tenancy expiry outcomes", () => {
  test("renewed, checkout confirmed or pending - they add up to the tenancies expiring", () => {
    const stays = [
      // renewed: its end moved to next year, but it was due to expire in November
      stay({ id: "r", end: "2027-05-31", stayingOn: true }),
      stay({ id: "c", checkoutStarted: true }),
      stay({ id: "l", leavingOn: "2026-11-20" }),
      stay({ id: "p" }),
      stay({ id: "x", firstEnd: "2026-12-31" }), // another month
    ];
    expect(expiryOutcomes(stays, "2026-11")).toEqual({
      expiring: 4,
      renewed: 1,
      checkout: 2,
      pending: 1,
    });
  });
});

describe("enquiries to check-ins", () => {
  const enquiries = [
    { enquiryId: "a", residentId: "ra", createdOn: "2026-11-02", feePaidOn: "2026-11-03" },
    { enquiryId: "b", residentId: "rb", createdOn: "2026-11-10", feePaidOn: "2026-11-12" },
    { enquiryId: "c", createdOn: "2026-11-20", feePaidOn: "" },
    { enquiryId: "d", residentId: "rd", createdOn: "2026-10-05", feePaidOn: "2026-10-06" },
  ];
  // a checks in in December - still November's cohort
  const arrivals = [{ residentId: "ra", on: "2026-12-01" }];
  test("a cohort by the month the enquiry came in", () => {
    expect(funnel(enquiries, arrivals, ["2026-11"])).toEqual({
      enquiries: 3,
      booked: 2,
      checkedIn: 1,
    });
  });
  test("monthly, January to the month, or the 12 months to it", () => {
    expect(funnelMonths("2026-03", "monthly")).toEqual(["2026-03"]);
    expect(funnelMonths("2026-03", "ytd")).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(funnelMonths("2026-03", "annual")).toHaveLength(12);
    expect(funnelMonths("2026-03", "annual")[0]).toBe("2025-04");
  });
});

describe("tenancy movement", () => {
  test("scheduled check-ins are start dates; move-ins are arrivals; net is in less out", () => {
    const stays = [
      stay({ id: "a", start: "2026-02-01" }),
      stay({ id: "b", start: "2026-02-15" }),
      stay({ id: "c", movedOutOn: "2026-02-20" }),
    ];
    const arrivals = [{ residentId: "a", on: "2026-02-01" }];
    const feb = tenancyMovement(stays, arrivals, "2026-02")[1]!;
    expect([feb.scheduled, feb.moveIns, feb.moveOuts, feb.net]).toEqual([2, 1, 1, 0]);
  });
});

describe("the Property filter", () => {
  const places: Places = {
    residences: [
      { id: "arc", name: "The Arc" },
      { id: "sol", name: "Solstice" },
    ],
    unit: { u1: "arc" },
    bed: { b1: "arc", b2: "sol" },
    tenancy: { t1: "arc" },
    resident: { r2: "sol" },
    enquiry: {},
  };
  test("a record is placed by its first known link; none chosen keeps every one", () => {
    const arc = inResidence(places, "arc");
    expect(arc({ bedId: "b1" })).toBe(true);
    expect(arc({ tenancyId: "t1", residentId: "r2" })).toBe(true); // the tenancy wins
    expect(arc({ residentId: "r2" })).toBe(false);
    expect(arc({})).toBe(false);
    expect(inResidence(places, "")({})).toBe(true);
  });
  test("money in one residence: its invoices, only the payments on them", () => {
    const inv = (id: string, residentId: string) => ({
      id,
      residentId,
      type: "rental",
      scheduled: false,
      date: "2026-11-01",
      dueDate: "2026-11-01",
      total: 100,
      deposit: 0,
    });
    const data = {
      invoices: [inv("i1", "r2"), inv("i2", "rx")],
      payments: [
        { invoiceId: "i1", amount: 100, paidOn: "2026-11-01", method: "Cash" },
        { invoiceId: "i2", amount: 50, paidOn: "2026-11-01", method: "Cash" },
      ],
      deposits: [{ label: "Security", amount: 500, residentId: "r2" }],
    };
    const sol = moneyIn(data, inResidence(places, "sol"));
    expect(sol.invoices.map((i) => i.id)).toEqual(["i1"]);
    expect(sol.payments.map((p) => p.amount)).toEqual([100]);
    expect(sol.deposits).toHaveLength(1);
  });
});
