import { ageInYears, istDayRange } from './time';

describe('istDayRange', () => {
  it('gives the IST calendar day as UTC instants [start, end)', () => {
    // 2026-03-10 23:59 IST = 18:29 UTC
    const r = istDayRange(new Date('2026-03-10T18:29:00Z'));
    expect(r.day).toBe('2026-03-10');
    expect(r.start.toISOString()).toBe('2026-03-09T18:30:00.000Z');
    expect(r.end.toISOString()).toBe('2026-03-10T18:30:00.000Z');
  });

  it('rolls to the next day at IST midnight, not UTC midnight', () => {
    expect(istDayRange(new Date('2026-03-10T18:30:00Z')).day).toBe('2026-03-11');
    expect(istDayRange(new Date('2026-03-10T23:59:00Z')).day).toBe('2026-03-11');
  });
});

describe('ageInYears', () => {
  const now = new Date('2026-06-15T06:30:00Z'); // 12:00 IST
  it('counts whole years by IST date', () => {
    expect(ageInYears(new Date('1990-06-15T00:00:00Z'), now)).toBe(36);
    expect(ageInYears(new Date('1990-06-16T00:00:00Z'), now)).toBe(35);
  });
  it('is null without a date of birth or for a future one', () => {
    expect(ageInYears(null, now)).toBeNull();
    expect(ageInYears(undefined, now)).toBeNull();
    expect(ageInYears(new Date('2030-01-01T00:00:00Z'), now)).toBeNull();
  });
});
