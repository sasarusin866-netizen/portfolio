// Чистый расчёт дат и окон. Даты хранятся как YYYY-MM-DD, время как HH:MM.

import {
  ACTIVE_STATUSES,
  BOOKING_DAYS_AHEAD,
  DATES_SHOWN,
  MIN_LEAD_MIN,
  SLOT_STEP_MIN,
  WORKDAYS,
  WORK_INTERVALS,
} from './config.js';

const WEEKDAYS_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const formatterCache = new Map();

function formatter(timeZone) {
  let value = formatterCache.get(timeZone);
  if (!value) {
    value = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, value);
  }
  return value;
}

/** Местные дата, время и минуты суток в поясе мастерской. */
export function localNow(now, timeZone) {
  const parts = {};
  for (const part of formatter(timeZone).formatToParts(now)) parts[part.type] = part.value;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return { date, minutes };
}

export function parseDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return value;
}

export function addDays(day, amount) {
  const [year, month, date] = day.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, date + amount));
  return value.toISOString().slice(0, 10);
}

export function weekday(day) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date)).getUTCDay();
}

export function dayLabel(day) {
  const [, month, date] = day.split('-');
  return `${WEEKDAYS_SHORT[weekday(day)]}, ${date}.${month}`;
}

export function parseMinutes(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function hhmm(total) {
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function taken(day, bookings) {
  const result = [];
  for (const booking of bookings) {
    if (booking.date !== day || !ACTIVE_STATUSES.includes(booking.status)) continue;
    const start = parseMinutes(booking.time);
    const duration = Number(booking.durationMin ?? booking.duration_min);
    if (start === null || !Number.isFinite(duration)) continue;
    result.push([start, start + duration]);
  }
  return result;
}

export function availableTimes(day, durationMin, bookings, now, timeZone) {
  if (!(durationMin > 0) || !parseDay(day) || !WORKDAYS.has(weekday(day))) return [];
  const occupied = taken(day, bookings);
  const current = localNow(now, timeZone);
  const result = [];
  for (const [windowStart, windowEnd] of WORK_INTERVALS) {
    for (let start = windowStart; start <= windowEnd - durationMin; start += SLOT_STEP_MIN) {
      const end = start + durationMin;
      if (day === current.date && start < current.minutes + MIN_LEAD_MIN) continue;
      if (occupied.some(([busyStart, busyEnd]) => start < busyEnd && busyStart < end)) continue;
      result.push(hhmm(start));
    }
  }
  return result;
}

export function availableDates(
  now,
  durationMin,
  bookings,
  timeZone,
  { daysAhead = BOOKING_DAYS_AHEAD, limit = DATES_SHOWN } = {},
) {
  if (limit <= 0) return [];
  const result = [];
  let day = localNow(now, timeZone).date;
  for (let offset = 0; offset <= Math.max(daysAhead, 0); offset += 1) {
    if (WORKDAYS.has(weekday(day)) && availableTimes(day, durationMin, bookings, now, timeZone).length) {
      result.push(day);
      if (result.length >= limit) break;
    }
    day = addDays(day, 1);
  }
  return result;
}
