export interface Member {
  name: string;
  email: string;
}

export interface Run {
  id: string;
  title: string;
  startsAt: Date;
  meetingPoint: string;
  signedUp: Member[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The runs that start on the day after `now`, by the UTC date. */
export function tomorrowsRuns(runs: readonly Run[], now: Date): Run[] {
  const tomorrow = new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10);
  return runs.filter((run) => run.startsAt.toISOString().slice(0, 10) === tomorrow);
}
