import { describe, expect, it } from 'vitest';
import { dayKey, shiftDay, weekWindow } from '../src/shared/date.js';

describe('date helpers', () => {
  it('reads the day key in a timezone', () => {
    expect(dayKey(new Date('2026-12-13T23:00:00Z'), 'UTC')).toBe('2026-12-13');
    expect(dayKey(new Date('2026-12-13T23:00:00Z'), 'Asia/Singapore')).toBe(
      '2026-12-14',
    );
  });

  it('shifts days across month and year boundaries', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('weekWindow', () => {
  it('returns the previous Monday-to-Sunday week in UTC', () => {
    const week = weekWindow(new Date('2026-12-14T08:00:00Z'), 'UTC');
    expect(week.fromDay).toBe('2026-12-07');
    expect(week.toDay).toBe('2026-12-14');
    expect(week.from.toISOString()).toBe('2026-12-07T00:00:00.000Z');
    expect(week.to.toISOString()).toBe('2026-12-14T00:00:00.000Z');
  });

  it('returns the same complete week when called mid-week', () => {
    const week = weekWindow(new Date('2026-12-16T12:00:00Z'), 'UTC');
    expect(week.fromDay).toBe('2026-12-07');
    expect(week.toDay).toBe('2026-12-14');
  });

  it('treats Sunday as the last day of the week', () => {
    const week = weekWindow(new Date('2026-12-13T23:00:00Z'), 'UTC');
    expect(week.fromDay).toBe('2026-11-30');
    expect(week.toDay).toBe('2026-12-07');
  });

  it('uses the configured timezone for boundaries', () => {
    const week = weekWindow(
      new Date('2026-12-14T00:30:00Z'),
      'Asia/Singapore',
    );
    expect(week.fromDay).toBe('2026-12-07');
    expect(week.toDay).toBe('2026-12-14');
    expect(week.from.toISOString()).toBe('2026-12-06T16:00:00.000Z');
    expect(week.to.toISOString()).toBe('2026-12-13T16:00:00.000Z');
  });
});
