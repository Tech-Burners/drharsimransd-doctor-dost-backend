// Every rate-window comparison in the codebase goes through this module.
// No raw Date arithmetic on hours or minutes anywhere else (CLAUDE.md, Timezone).
//
// All window logic is evaluated in Asia/Kolkata on the server. Dates are stored in UTC.
import { formatInTimeZone, fromZonedTime, toZonedTime } from 'date-fns-tz';

export const IST_TIMEZONE = 'Asia/Kolkata';

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The current instant, as an IST wall-clock Date. See toIst() for the caveat. */
export const nowInIst = (): Date => toIst(new Date());

/**
 * Returns a Date whose LOCAL fields (getHours(), getMinutes() ...) read as the IST wall
 * clock for the given instant. It is for reading wall-clock fields only. Never compare it
 * with a real instant and never store it: it is not the same moment as the input.
 */
export const toIst = (date: Date): Date => toZonedTime(date, IST_TIMEZONE);

/** Minutes since IST midnight (0..1439) for the given instant. */
export const istMinuteOfDay = (date: Date): number => {
  const [hh, mm] = formatInTimeZone(date, IST_TIMEZONE, 'HH:mm').split(':');
  return Number(hh) * 60 + Number(mm);
};

/**
 * The IST calendar day containing `date`, as real UTC instants: [start, end). India has no
 * daylight saving, so every IST day is exactly 24 hours; the next midnight is still derived
 * through the time zone rather than by adding hours.
 */
export const istDayRange = (date: Date): { start: Date; end: Date; day: string } => {
  const day = formatInTimeZone(date, IST_TIMEZONE, 'yyyy-MM-dd');
  const start = fromZonedTime(`${day}T00:00:00`, IST_TIMEZONE);
  // Noon of the following IST day is safely inside it; take that day's midnight.
  const nextDay = formatInTimeZone(new Date(start.getTime() + 36 * 3600 * 1000), IST_TIMEZONE, 'yyyy-MM-dd');
  const end = fromZonedTime(`${nextDay}T00:00:00`, IST_TIMEZONE);
  return { start, end, day };
};

/**
 * The last `count` IST calendar months up to and including the one containing `date`,
 * oldest first, as real UTC instants [start, end) with the month label (yyyy-MM). Month
 * boundaries are IST midnights on the 1st, derived through the time zone.
 */
export const istMonthRanges = (date: Date, count: number): Array<{ month: string; start: Date; end: Date }> => {
  const [y, m] = formatInTimeZone(date, IST_TIMEZONE, 'yyyy-MM').split('-').map(Number);
  const label = (index: number) => {
    // index counts months since year 0, so negative offsets roll the year correctly.
    const year = Math.floor(index / 12);
    const month = (index % 12) + 1;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
  };
  const current = y * 12 + (m - 1);
  const out: Array<{ month: string; start: Date; end: Date }> = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const month = label(current - i);
    out.push({
      month,
      start: fromZonedTime(`${month}-01T00:00:00`, IST_TIMEZONE),
      end: fromZonedTime(`${label(current - i + 1)}-01T00:00:00`, IST_TIMEZONE),
    });
  }
  return out;
};

/**
 * An inclusive range of IST calendar days (yyyy-MM-dd), as real UTC instants: start = IST midnight
 * opening `fromDay`, end = IST midnight closing `toDay` (exclusive). Either side may be omitted.
 */
export const istDayBounds = (fromDay?: string, toDay?: string): { start?: Date; end?: Date } => ({
  ...(fromDay ? { start: fromZonedTime(`${fromDay}T00:00:00`, IST_TIMEZONE) } : {}),
  ...(toDay ? { end: istDayRange(fromZonedTime(`${toDay}T00:00:00`, IST_TIMEZONE)).end } : {}),
});

const DAY_LABEL = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The IST calendar day labelled `day` (yyyy-MM-dd), as real UTC instants [start, end). */
export const istDay = (day: string): { start: Date; end: Date; day: string } => {
  if (!DAY_LABEL.test(day)) throw new Error(`Not an IST day label: ${day}`);
  return istDayRange(fromZonedTime(`${day}T00:00:00`, IST_TIMEZONE));
};

/** The calendar day label `n` days after `day` (n may be negative). Pure calendar arithmetic on the label. */
export const addIstDays = (day: string, n: number): string => {
  const m = DAY_LABEL.exec(day);
  if (!m) throw new Error(`Not an IST day label: ${day}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n)).toISOString().slice(0, 10);
};

/** The IST day before the one containing `now`. */
export const previousIstDay = (now: Date): string => addIstDays(istDayRange(now).day, -1);

/** Every IST day label from `from` to `to`, inclusive, oldest first. Empty when from > to. */
export const istDaysBetween = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addIstDays(d, 1)) out.push(d);
  return out;
};

/** Whole years from a date of birth to `now`, by IST calendar date. null without a dob. */
export const ageInYears = (dateOfBirth: Date | null | undefined, now: Date): number | null => {
  if (!dateOfBirth) return null;
  const [by, bm, bd] = formatInTimeZone(dateOfBirth, IST_TIMEZONE, 'yyyy-MM-dd').split('-').map(Number);
  const [ny, nm, nd] = formatInTimeZone(now, IST_TIMEZONE, 'yyyy-MM-dd').split('-').map(Number);
  const age = ny - by - (nm < bm || (nm === bm && nd < bd) ? 1 : 0);
  return age >= 0 ? age : null;
};

const parseHHmm = (value: string): number => {
  const match = HHMM.exec(value);
  if (!match) {
    throw new RangeError(`Invalid HH:mm time: "${value}"`);
  }
  return Number(match[1]) * 60 + Number(match[2]);
};

/**
 * True when the IST wall-clock time of `date` falls inside [startHHmm, endHHmm).
 * Start is inclusive, end is exclusive. When start is later than end the window wraps
 * past midnight, e.g. 20:00 -> 06:00. A window whose start equals its end is ambiguous
 * (empty or all day) and is rejected; PlatformSetting forbids it for the same reason.
 */
export const isWithinWindow = (
  date: Date,
  startHHmm: string,
  endHHmm: string,
): boolean => {
  const start = parseHHmm(startHHmm);
  const end = parseHHmm(endHHmm);
  if (start === end) {
    throw new RangeError('Window start and end must differ');
  }
  const minute = istMinuteOfDay(date);
  return start < end
    ? minute >= start && minute < end
    : minute >= start || minute < end;
};
