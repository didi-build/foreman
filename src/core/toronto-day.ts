// Didi's days: the app and the reports count by the calendar day in Toronto. Pure.

export const TIME_ZONE = "America/Toronto";

/** The Toronto day of a moment, as YYYY-MM-DD, which is how Canadian English writes a date. */
export function torontoDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/** The calendar day this many days after `day`. */
export function addDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

export const nextDay = (day: string): string => addDays(day, 1);

/**
 * The moment a Toronto day starts. Toronto is four or five hours behind UTC, and its clocks change
 * at 2 am, so midnight is the one of the two hours that is that day while the hour before is not.
 */
export function startOfTorontoDay(day: string): Date {
  const summer = new Date(`${day}T04:00:00Z`);
  return torontoDay(summer) === day ? summer : new Date(`${day}T05:00:00Z`);
}
