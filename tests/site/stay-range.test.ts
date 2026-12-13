import { expect, test } from "vitest";
import { dayRole, groupStayRules, isDayDisabled, pickStayDate, type StayRules } from "@/lib/stayRange";

const day = (n: number) => new Date(2026, 11, n);
const lodging = (id: string, minStay = 2, maxStay = 30, leadTimeDays = 0) => ({ id, minStay, maxStay, leadTimeDays });
const rulesWith = (busy: Record<string, number[]>, lodgings = Object.keys(busy).map((id) => lodging(id)), today = day(1)): StayRules =>
  groupStayRules(lodgings, today, (id, night) => !busy[id].some((n) => day(n).getTime() === night.getTime()));

test("first pick is the check-in, second one the check-out", () => {
  const rules = rulesWith({ a: [] });
  const first = pickStayDate(undefined, day(10), rules);
  expect(first).toEqual({ from: day(10), to: undefined });
  expect(pickStayDate(first, day(13), rules)).toEqual({ from: day(10), to: day(13) });
});

test("an earlier day becomes the new check-in and the same day clears it", () => {
  const rules = rulesWith({ a: [] });
  expect(pickStayDate({ from: day(10) }, day(8), rules)).toEqual({ from: day(8), to: undefined });
  expect(pickStayDate({ from: day(10) }, day(10), rules)).toBeUndefined();
});

test("a complete selection starts over with a new check-in", () => {
  const rules = rulesWith({ a: [] });
  expect(pickStayDate({ from: day(10), to: day(13) }, day(12), rules)).toEqual({ from: day(12), to: undefined });
});

test("stays shorter than the minimum can't be picked", () => {
  const rules = rulesWith({ a: [] }, [lodging("a", 3)]);
  const range = { from: day(10) };
  expect(isDayDisabled(range, day(12), rules)).toBe(true);
  expect(pickStayDate(range, day(12), rules)).toBe(range);
  expect(dayRole(range, day(13), rules)).toBe("departure");
});

test("the night someone else arrives is a valid check-out, not beyond it", () => {
  const rules = rulesWith({ a: [13, 14] });
  expect(dayRole({ from: day(10) }, day(13), rules)).toBe("departure");
  expect(dayRole({ from: day(10) }, day(14), rules)).toBe("none");
  // A later free day is a new check-in instead of a stay across the booking.
  expect(dayRole({ from: day(10) }, day(15), rules)).toBe("arrival");
});

test("a stay must fit in one lodging, not be split between two", () => {
  const rules = rulesWith({ a: [12, 13, 14], b: [8, 9, 10, 11] });
  expect(dayRole({ from: day(9) }, day(12), rules)).toBe("departure"); // only "a"
  expect(dayRole({ from: day(9) }, day(14), rules)).not.toBe("departure");
});

test("no check-in without room for the minimum stay, before today or within the notice period", () => {
  const rules = rulesWith({ a: [11] }, [lodging("a", 2, 30, 3)]);
  expect(rules.canArrive(day(10))).toBe(false);
  expect(rules.canArrive(day(3))).toBe(false);
  expect(rules.canArrive(day(4))).toBe(true);
  expect(rules.canArrive(new Date(2026, 10, 30))).toBe(false);
});

test("the days of a complete selection are never shown as disabled", () => {
  const rules = rulesWith({ a: [13, 14] });
  expect(isDayDisabled({ from: day(10), to: day(13) }, day(13), rules)).toBe(false);
  expect(isDayDisabled(undefined, day(13), rules)).toBe(true);
});

test("the maximum stay limits the check-out", () => {
  const rules = rulesWith({ a: [] }, [lodging("a", 1, 5)]);
  expect(dayRole({ from: day(10) }, day(15), rules)).toBe("departure");
  expect(dayRole({ from: day(10) }, day(16), rules)).toBe("arrival");
});
