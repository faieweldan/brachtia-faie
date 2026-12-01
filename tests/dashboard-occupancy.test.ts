import { describe, expect, test } from "bun:test";
import {
  livedUntil,
  maxSpaces,
  monthsFor,
  occupancyByMonth,
  rentAndPayments,
  type DashStay,
} from "../src/lib/dashboard-occupancy";
import { isMoveInInvoice } from "../src/lib/invoices";

// the dashboard's two monthly charts (1 Dec 2026)
const today = "2026-03-15";
const stay = (over: Partial<DashStay>): DashStay => ({
  id: "s",
  start: "2026-01-01",
  end: "2026-12-31",
  leavingOn: "",
  movedOutOn: "",
  letWhole: false,
  rent: 310,
  steps: [],
  ...over,
});
const rooms = [
  { letter: "A", beds: 2 }, // twin
  { letter: "B", beds: 2 }, // twin
  { letter: "C", beds: 1 }, // single
  { letter: "Unit", beds: 1 }, // a whole-unit slot: not a bed of its own
];

describe("spaces", () => {
  test("max spaces: a twin room is two, a single one, a Unit slot none", () => {
    expect(maxSpaces(rooms)).toBe(5);
  });

  test("months: this year to now, or the last 6 across the new year", () => {
    expect(monthsFor(today, "year").map((m) => m.key)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(monthsFor(today, "6").map((m) => m.key)).toEqual([
      "2025-10",
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02",
      "2026-03",
    ]);
  });

  test("a twin let whole is one space: ready drops by one, occupied counts one", () => {
    const m = occupancyByMonth(rooms, [stay({ letWhole: true }), stay({ id: "b" })], today);
    expect(m.map((x) => [x.max, x.ready, x.occupied])).toEqual([
      [5, 4, 2],
      [5, 4, 2],
      [5, 4, 2],
    ]);
  });

  test("occupied is counted on the month's last day - today for this month", () => {
    const m = occupancyByMonth(
      rooms,
      [
        stay({ id: "left", end: "2026-01-20" }), // gone before 31 Jan
        stay({ id: "late", start: "2026-03-20" }), // not in yet on 15 Mar
      ],
      today,
    );
    expect(m.map((x) => x.occupied)).toEqual([0, 0, 0]);
  });

  test("the day they leave or move out ends the stay, the earliest of the three", () => {
    expect(livedUntil(stay({ leavingOn: "2026-06-10" }))).toBe("2026-06-10");
    expect(livedUntil(stay({ leavingOn: "2026-06-10", movedOutOn: "2026-05-01" }))).toBe("2026-05-01");
    expect(livedUntil(stay({ end: "" }))).toBe("");
  });
});

describe("rent for the month and confirmed rent", () => {
  test("rent is priced by the day: a resident in from 16 Jan pays half of January", () => {
    const m = occupancyByMonth(rooms, [stay({ start: "2026-01-16", rent: 310 })], today);
    expect(m.map((x) => x.rent)).toEqual([160, 310, 310]);
  });

  test("a rent change counts from its own day", () => {
    const steps = [{ id: "x", from: "2026-02-01", oldRent: 310, newRent: 620 }];
    const m = occupancyByMonth(rooms, [stay({ rent: 620, steps })], today);
    expect(m.map((x) => x.rent)).toEqual([310, 620, 620]);
  });

  test("an early leaver: rent stops on the day they moved out, confirmed rent runs to the contract's end", () => {
    const r = rentAndPayments([stay({ movedOutOn: "2026-02-14", rent: 280 })], [], [], today);
    expect(r.map((x) => [x.rent, x.confirmed])).toEqual([
      [280, 280],
      [140, 280],
      [0, 280],
    ]);
  });

  test("a stay with no start date brings in nothing", () => {
    expect(occupancyByMonth(rooms, [stay({ start: "" })], today)[0]!.rent).toBe(0);
  });
});

describe("rent billed and paid", () => {
  const inv = (id: string, dueDate: string, total: number, extra = {}) => ({
    id,
    type: "rental",
    scheduled: false,
    date: dueDate,
    dueDate,
    total,
    deposit: 0,
    ...extra,
  });
  const invoices = [
    inv("jan", "2026-01-05", 500),
    inv("feb", "2026-02-05", 500),
    inv("mar", "2026-03-05", 500, { scheduled: true }), // not billed yet
    { ...inv("ip", "2026-01-05", 900), type: "initial" }, // not rent
  ];
  const payments = [
    { invoiceId: "jan", amount: 500, paidOn: "2026-02-20", method: "Cash" }, // paid late: still January's
    { invoiceId: "feb", amount: 200, paidOn: "2026-02-05", method: "Cash" },
    { invoiceId: "ip", amount: 900, paidOn: "2026-01-02", method: "Cash" },
  ];
  test("billed by due month; paid on those same invoices, whenever it came", () => {
    const r = rentAndPayments([], invoices, payments, today);
    expect(r.map((x) => [x.key, x.billed, x.paid])).toEqual([
      ["2026-01", 500, 500],
      ["2026-02", 500, 200],
      ["2026-03", 0, 0],
    ]);
  });
});

describe("the move-in invoice", () => {
  test("an initial invoice that stands, not a later difference", () => {
    expect(isMoveInInvoice({ invoice_type: "initial", status: "paid", notes: "" })).toBe(true);
    expect(isMoveInInvoice({ invoice_type: "initial", status: "void", notes: "" })).toBe(false);
    expect(
      isMoveInInvoice({ invoice_type: "initial", status: "paid", notes: "Initial payment difference - Room change" }),
    ).toBe(false);
    expect(isMoveInInvoice({ invoice_type: "rental", status: "paid", notes: null })).toBe(false);
  });
});
