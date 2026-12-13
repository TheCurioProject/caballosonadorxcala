import { addDays, differenceInCalendarDays, isSameDay } from "date-fns";

/** Dates picked on a booking calendar: first the check-in, then the check-out. */
export type StayDates = { from: Date | undefined; to?: Date };

export type StayRules = {
  /** Whether a stay can start on that day. */
  canArrive: (day: Date) => boolean;
  /** Whether a stay that starts on `from` can end on `day`. */
  canDepart: (from: Date, day: Date) => boolean;
  /** Last day a stay starting on `from` can end, or null when none can. */
  lastDeparture: (from: Date) => Date | null;
};

const choosingDeparture = (range: StayDates | undefined): range is { from: Date; to?: undefined } =>
  Boolean(range?.from && !range.to);

/** What picking `day` means given what is already selected ("none": not pickable). */
export function dayRole(range: StayDates | undefined, day: Date, rules: StayRules): "arrival" | "departure" | "clear" | "none" {
  if (choosingDeparture(range)) {
    if (isSameDay(day, range.from)) return "clear";
    if (day > range.from) {
      if (rules.canDepart(range.from, day)) return "departure";
      // Days up to the last possible check-out can't quietly become a new
      // check-in (too short a stay, closed departure…); later days can.
      const last = rules.lastDeparture(range.from);
      if (last && day <= last) return "none";
    }
  }
  return rules.canArrive(day) ? "arrival" : "none";
}

/** The selection after picking `day`; a complete selection starts over. */
export function pickStayDate<T extends StayDates>(range: T | undefined, day: Date, rules: StayRules): T | { from: Date; to: Date | undefined } | undefined {
  switch (dayRole(range, day, rules)) {
    case "arrival": return { from: day, to: undefined };
    case "departure": return { from: range!.from!, to: day };
    case "clear": return undefined;
    default: return range;
  }
}

/** Days shown as disabled. The days of a complete selection never are. */
export function isDayDisabled(range: StayDates | undefined, day: Date, rules: StayRules) {
  if (range?.from && range.to && day >= range.from && day <= range.to) return false;
  return dayRole(range, day, rules) === "none";
}

export type LodgingWindow = { id: string; minStay: number; maxStay: number; leadTimeDays: number };

/**
 * Rules of the group search: a stay is possible when at least one lodging is
 * free every night of it and it fits that lodging's minimum and maximum stay.
 * CALA still quotes the result (rates, per-date rules).
 */
export function groupStayRules(lodgings: LodgingWindow[], today: Date, isFree: (lodgingId: string, night: Date) => boolean): StayRules {
  const cache = new Map<number, Array<{ min: number; run: number }>>();
  // Consecutive free nights each lodging has from `from`, up to its maximum stay.
  const runs = (from: Date) => {
    const key = from.getTime();
    let value = cache.get(key);
    if (!value) {
      value = lodgings
        .filter((l) => differenceInCalendarDays(from, today) >= l.leadTimeDays)
        .map((l) => {
          let run = 0;
          while (run < l.maxStay && isFree(l.id, addDays(from, run))) run++;
          return { min: Math.max(1, l.minStay), run };
        })
        .filter((l) => l.run >= l.min);
      cache.set(key, value);
    }
    return value;
  };
  return {
    canArrive: (day) => day >= today && runs(day).length > 0,
    canDepart: (from, day) => {
      const nights = differenceInCalendarDays(day, from);
      return nights >= 1 && runs(from).some((l) => nights >= l.min && nights <= l.run);
    },
    lastDeparture: (from) => {
      const longest = Math.max(0, ...runs(from).map((l) => l.run));
      return longest ? addDays(from, longest) : null;
    },
  };
}
