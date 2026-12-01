import { describe, expect, test } from "bun:test";
import { depositKind, depositsHeld, rentDueByMonth, rentDueRange } from "../src/lib/dashboard-money";

describe("deposits held", () => {
  test("each line goes to its kind by name", () => {
    expect(depositKind("Utility Deposit")).toBe("utility");
    expect(depositKind("Security deposit")).toBe("security");
    expect(depositKind("Access Card Deposit")).toBe("access");
  });
  test("total equals the parts; credit moves come off", () => {
    const h = depositsHeld([
      { label: "Utility Deposit", amount: 300 },
      { label: "Security Deposit", amount: 500 },
      { label: "Access card", amount: 50 },
      { label: "Security Deposit", amount: -200 },
    ]);
    expect(h.byKind).toEqual({ security: 300, utility: 300, access: 50, other: 0 });
    expect(h.total).toBe(650);
  });
  test("nothing held is zero, not negative", () => {
    expect(depositsHeld([{ label: "Security", amount: -5 }]).total).toBe(0);
  });
});

describe("upcoming scheduled rent due", () => {
  const rent = (id: string, dueDate: string, total: number, scheduled = false) => ({
    id,
    type: "rental",
    scheduled,
    date: dueDate,
    dueDate,
    total,
    deposit: 0,
  });
  const invoices = [
    rent("oct", "2026-10-05", 300), // billed, paid or not
    rent("nov", "2026-11-05", 300),
    rent("dec", "2026-12-05", 310, true), // still scheduled
    rent("dec2", "2026-12-20", 90, true),
    { ...rent("ip", "2026-11-05", 999), type: "initial" }, // not rent
  ];
  test("every rent invoice by its due month, billed or scheduled; months before this one are past", () => {
    expect(rentDueByMonth(invoices, "2026-10", 4, "2026-12-01").map((r) => [r.key, r.amount, r.count, r.past])).toEqual([
      ["2026-10", 300, 1, true],
      ["2026-11", 300, 1, true],
      ["2026-12", 400, 2, false],
      ["2027-01", 0, 0, false],
    ]);
  });
  test("a start can be any month from the first rent due to the last", () => {
    expect(rentDueRange(invoices, "2026-12-01")).toEqual(["2026-10", "2026-11", "2026-12"]);
  });
});

describe("money cards", () => {
  const {
    salesYtd,
    overdueRent,
    monthlyReceipts,
  } = require("../src/lib/dashboard-money");
  const now = "2026-11-30";
  const inv = (id: string, type: string, date: string, total: number, deposit = 0, extra = {}) => ({
    id,
    type,
    scheduled: false,
    date,
    dueDate: date,
    total,
    deposit,
    ...extra,
  });
  const invoices = [
    // initial payment: RM1,000 of charges and a RM500 deposit
    inv("ip", "initial", "2026-03-01", 1500, 500),
    inv("rp1", "rental", "2026-10-05", 800), // 56 days late
    inv("rp2", "rental", "2026-11-20", 800), // 10 days late
    inv("rp3", "rental", "2026-08-01", 800), // 121 days late, part paid
    inv("rp4", "rental", "2026-11-25", 800, 0, { scheduled: true }), // not billed: owes nothing
    inv("ac", "charge", "2026-11-02", 100),
    inv("old", "rental", "2025-12-05", 800), // last year: not this year's sales
  ];
  const pay = (invoiceId: string, amount: number, paidOn: string, method = "Bank Transfer") => ({
    invoiceId,
    amount,
    paidOn,
    method,
  });
  const payments = [
    pay("ip", 600, "2026-02-20"), // booking fee: charges only
    pay("ip", 900, "2026-03-03"), // the rest: RM400 charges, RM500 deposit
    pay("rp3", 300, "2026-08-10"),
    pay("ac", 100, "2026-11-28", "Deposit applied"), // money moved, not received
    pay("old", 800, "2026-01-04"),
  ];

  test("sales leave deposits out and count this year's invoices only", () => {
    const s = salesYtd(invoices, payments, now);
    // 1,000 + 800 x 3 billed + 100 = 3,500 (the scheduled one and last year's left out)
    expect(s).toEqual({ year: "2026", invoiced: 3500, paid: 1400, unpaid: 2100 });
  });

  test("a part-paid initial payment pays its charges first", () => {
    const s = salesYtd([inv("ip", "initial", "2026-03-01", 1500, 500)], [pay("ip", 1200, "2026-03-01")], now);
    expect(s.paid).toBe(1000);
  });

  test("overdue rent goes into bands by days late, and skips scheduled and paid rent", () => {
    const o = overdueRent(invoices, payments, now);
    expect(o.bands.map((b: any) => [b.key, b.amount, b.count])).toEqual([
      ["d30", 800, 1],
      ["d60", 800, 1],
      ["d61", 500, 1],
    ]);
    expect(o).toMatchObject({ total: 2100, count: 3 });
  });

  test("rent due today is not overdue yet", () => {
    expect(overdueRent([inv("t", "rental", now, 800)], [], now).count).toBe(0);
  });

  test("monthly receipts split the initial payment and leave out money moved", () => {
    const r = monthlyReceipts(invoices, payments, now);
    expect(r.months).toHaveLength(11);
    const month = (k: string) => r.months.find((m: any) => m.key === k);
    expect(month("2026-02")).toMatchObject({ initial: 600, deposit: 0, total: 600 });
    expect(month("2026-03")).toMatchObject({ initial: 400, deposit: 500, total: 900 });
    expect(month("2026-01")).toMatchObject({ rent: 800 });
    expect(month("2026-11")!.total).toBe(0); // the deposit applied is not cash
    expect(r.totals).toEqual({ initial: 1000, deposit: 500, rent: 1100, charges: 0 });
    // the parts add up to the line
    expect(r.months.every((m: any) => m.initial + m.deposit + m.rent + m.charges === m.total)).toBe(true);
  });

  test("deposits split into held and pending checkout, adding up to the total", () => {
    const h = depositsHeld([
      { label: "Security Deposit", amount: 500 },
      { label: "Utility Deposit", amount: 300, pending: true },
      { label: "Security Deposit", amount: -100, pending: true },
    ]);
    expect(h).toMatchObject({ total: 700, pending: 200, held: 500 });
  });
});
