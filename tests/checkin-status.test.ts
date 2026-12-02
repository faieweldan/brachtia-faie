import { describe, expect, test } from "bun:test";

import { checkInStatus, dueForAutoCheckIn, needsCheckInBooking } from "../src/lib/checkin";

describe("check-in status", () => {
  test("a day and a time is booked, whatever the reminder box says", () => {
    expect(checkInStatus({ on: "2026-10-16", slot: "10:00", remind: true })).toBe("booked");
  });
  test("the reminder, or nothing", () => {
    expect(checkInStatus({ on: null, slot: "", remind: true })).toBe("remind");
    expect(checkInStatus({ on: null, slot: "", remind: false })).toBe("none");
  });
});

describe("chasing an arrival", () => {
  const today = "2026-10-10";
  test("moving in within the week, not booked", () => {
    expect(needsCheckInBooking("2026-10-15", "remind", today)).toBe(true);
    expect(needsCheckInBooking("2026-10-17", "none", today)).toBe(true);
  });
  test("too far ahead, or already booked", () => {
    expect(needsCheckInBooking("2026-10-18", "none", today)).toBe(false);
    expect(needsCheckInBooking("2026-10-15", "booked", today)).toBe(false);
  });
  test("started, while the arrival window is open; not after", () => {
    expect(needsCheckInBooking("2026-10-03", "none", today)).toBe(true);
    expect(needsCheckInBooking("2026-10-02", "none", today)).toBe(false);
  });
  test("no move-in date", () => {
    expect(needsCheckInBooking("", "none", today)).toBe(false);
  });
});

describe("a check-in that records itself", () => {
  const now = "2026-12-02T16:05:00.000Z"; // 00:05 KL, 3 Dec
  const appt = {
    resident_id: "r1",
    starts_at: "2026-11-30T08:00:00.000Z",
    status: "confirmed",
    assigned_staff: "Norfadirah",
  };
  test("time passed, staff on it", () => {
    expect(dueForAutoCheckIn(appt, now)).toBe(true);
    expect(dueForAutoCheckIn({ ...appt, status: "new" }, now)).toBe(true);
  });
  test("nobody on it - from the student's link, not yet taken", () => {
    expect(dueForAutoCheckIn({ ...appt, assigned_staff: " " }, now)).toBe(false);
  });
  test("still to come", () => {
    expect(dueForAutoCheckIn({ ...appt, starts_at: "2026-12-03T08:00:00.000Z" }, now)).toBe(false);
  });
  test("staff's answer stands: completed, no-show, cancelled", () => {
    for (const status of ["completed", "no_show", "cancelled"])
      expect(dueForAutoCheckIn({ ...appt, status }, now)).toBe(false);
  });
  test("no resident linked", () => {
    expect(dueForAutoCheckIn({ ...appt, resident_id: null }, now)).toBe(false);
  });
});
