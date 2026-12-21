import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addDays,
  availableDates,
  availableTimes,
  dayLabel,
  localNow,
  parseDay,
  weekday,
} from '../src/slots.js';
import { normalizePhone } from '../src/engine.js';

const TZ = 'Asia/Novosibirsk';
const MONDAY_10 = new Date('2026-12-21T03:00:00Z'); // пн, 21.12.2026, 10:00 по Новосибирску

test('местное время и дни недели считаются в поясе мастерской', () => {
  assert.deepEqual(localNow(MONDAY_10, TZ), { date: '2026-12-21', minutes: 600 });
  assert.equal(weekday('2026-12-21'), 1);
  assert.equal(weekday('2026-12-27'), 0);
  assert.equal(dayLabel('2026-12-21'), 'пн, 21.12');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(parseDay('2026-02-30'), null);
});

test('окна учитывают начало рабочего дня, полчаса запаса и обед', () => {
  const times = availableTimes('2026-12-21', 30, [], MONDAY_10, TZ);
  assert.equal(times[0], '10:30');
  assert.equal(times.includes('10:00'), false);
  assert.equal(times.includes('12:30'), true);
  assert.equal(times.includes('13:00'), false);
  assert.equal(times.includes('14:00'), true);
  assert.equal(times.at(-1), '17:30');
  assert.equal(availableTimes('2026-12-27', 30, [], MONDAY_10, TZ).length, 0);
});

test('длительность и занятые интервалы исключают пересечения', () => {
  const cleaning = availableTimes('2026-12-21', 60, [], new Date('2026-12-21T02:00:00Z'), TZ);
  assert.equal(cleaning[0], '10:00');
  assert.equal(cleaning.includes('12:30'), false);
  assert.equal(cleaning.at(-1), '17:00');
  const bookings = [{ date: '2026-12-21', time: '11:00', durationMin: 60, status: 'new' }];
  const after = availableTimes('2026-12-21', 30, bookings, MONDAY_10, TZ);
  for (const blocked of ['11:00', '11:30']) assert.equal(after.includes(blocked), false);
  assert.equal(after.includes('10:30'), true);
  assert.equal(after.includes('12:00'), true);
  assert.equal(after.includes('12:30'), true);
  assert.equal(
    availableTimes('2026-12-21', 30, [{ ...bookings[0], status: 'cancelled' }], MONDAY_10, TZ).includes('11:00'),
    true,
  );
});

test('даты идут подряд, пропускают воскресенья и ограничены пятью', () => {
  const dates = availableDates(MONDAY_10, 30, [], TZ);
  assert.deepEqual(dates, ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']);
  const fromThursday = availableDates(new Date('2026-12-24T03:00:00Z'), 30, [], TZ);
  assert.equal(fromThursday.includes('2026-12-27'), false);
  assert.equal(fromThursday.length, 5);
  assert.equal(availableDates(MONDAY_10, 30, [], TZ, { limit: 0 }).length, 0);
});

test('телефоны нормализуются как в Python-версии', () => {
  assert.equal(normalizePhone('8 (913) 000-00-00'), '+79130000000');
  assert.equal(normalizePhone('+7 913 000-00-00'), '+79130000000');
  assert.equal(normalizePhone('9130000000'), '+79130000000');
  assert.equal(normalizePhone('+49 123 4567890'), '+491234567890');
  assert.equal(normalizePhone('123'), null);
  assert.equal(normalizePhone('1'.repeat(16)), null);
});
