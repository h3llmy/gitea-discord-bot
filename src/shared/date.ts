export type DayWindow = { from: Date; to: Date };

export type WeekWindow = DayWindow & {
  /** Monday that starts the week. */
  fromDay: string;
  /** Monday that ends the week (exclusive). */
  toDay: string;
};

/** ISO `YYYY-MM-DD` for `d` as seen in `tz`. */
export function dayKey(d: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Shift an ISO day by `delta` days. */
export function shiftDay(day: string, delta: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

/** Offset of `tz` from UTC at `at`, in milliseconds. */
export function tzOffsetMs(at: Date, tz: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = dtf.formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '0';
  const asUTC = Date.UTC(
    Number(get('year')),
    Number(get('month')) - 1,
    Number(get('day')),
    Number(get('hour')) % 24,
    Number(get('minute')),
    Number(get('second')),
  );
  return asUTC - at.getTime();
}

/** Convert a wall-clock day/time in `tz` to the matching instant. */
export function wallToUtc(day: string, hm: string, tz: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  const [h, min] = hm.split(':').map(Number);
  let guess = new Date(Date.UTC(y, m - 1, d, h, min, 0));
  for (let i = 0; i < 2; i++) {
    guess = new Date(Date.UTC(y, m - 1, d, h, min, 0) - tzOffsetMs(guess, tz));
  }
  return guess;
}

/** Calendar day window `[00:00, next 00:00)` in `tz`. */
export function windowForDay(day: string, tz: string): DayWindow {
  return {
    from: wallToUtc(day, '00:00', tz),
    to: wallToUtc(shiftDay(day, 1), '00:00', tz),
  };
}

/**
 * The most recent complete Monday-to-Sunday week in `tz`, as
 * `[previous Monday 00:00, this Monday 00:00)`.
 */
export function weekWindow(now: Date, tz: string): WeekWindow {
  const today = dayKey(now, tz);
  const [y, m, d] = today.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const daysSinceMonday = (weekday + 6) % 7;
  const thisMonday = shiftDay(today, -daysSinceMonday);
  const lastMonday = shiftDay(thisMonday, -7);
  return {
    fromDay: lastMonday,
    toDay: thisMonday,
    from: wallToUtc(lastMonday, '00:00', tz),
    to: wallToUtc(thisMonday, '00:00', tz),
  };
}
