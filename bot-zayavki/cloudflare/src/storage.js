// Хранилище на Cloudflare D1. Условие занятости и вставка это один SQL-запрос,
// поэтому два одновременных подтверждения не могут занять одно окно.

import { ACTIVE_STATUSES, STATUS_LABELS, STATUS_NEW } from './config.js';
import { parseMinutes } from './slots.js';

export class SlotTakenError extends Error {}
export class BookingNotFoundError extends Error {}

export function emptyDialog(userId) {
  return { userId, step: 'idle', serviceId: '', date: '', time: '', name: '', phone: '' };
}

function rowToBooking(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    serviceId: row.service_id,
    date: row.date,
    time: row.time,
    durationMin: row.duration_min,
    name: row.name,
    phone: row.phone,
    status: row.status,
    createdAt: row.created_at,
  };
}

export class D1Storage {
  constructor(db) {
    this.db = db;
  }

  async listActive() {
    const { results } = await this.db
      .prepare("SELECT * FROM bookings WHERE status IN ('new', 'confirmed') ORDER BY date, time, id")
      .all();
    return (results || []).map(rowToBooking);
  }

  async listForUser(userId) {
    const { results } = await this.db
      .prepare(
        "SELECT * FROM bookings WHERE user_id = ? AND status IN ('new', 'confirmed') ORDER BY date, time, id",
      )
      .bind(userId)
      .all();
    return (results || []).map(rowToBooking);
  }

  async get(bookingId) {
    const row = await this.db.prepare('SELECT * FROM bookings WHERE id = ?').bind(bookingId).first();
    return rowToBooking(row);
  }

  /**
   * Атомарное создание заявки. Если в базе уже есть активная заявка,
   * пересекающаяся с новой, INSERT ... SELECT вставит ноль строк.
   */
  async addBooking(booking) {
    const start = parseMinutes(booking.time);
    if (start === null || !(booking.durationMin > 0)) throw new Error('Некорректное время заявки');
    const end = start + booking.durationMin;
    const createdAt = booking.createdAt || new Date().toISOString();
    const result = await this.db
      .prepare(
        `INSERT INTO bookings
           (user_id, service_id, date, time, start_min, duration_min, name, phone, status, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE NOT EXISTS (
           SELECT 1 FROM bookings
           WHERE date = ?
             AND status IN ('new', 'confirmed')
             AND ? < start_min + duration_min
             AND start_min < ?
         )`,
      )
      .bind(
        booking.userId,
        booking.serviceId,
        booking.date,
        booking.time,
        start,
        booking.durationMin,
        booking.name,
        booking.phone,
        STATUS_NEW,
        createdAt,
        booking.date,
        start,
        end,
      )
      .run();
    if (!result?.success) throw new Error('D1 не сохранила заявку');
    const changes = result.meta?.changes ?? 0;
    if (changes === 0) throw new SlotTakenError('Выбранное окно уже занято');
    const id = result.meta?.last_row_id;
    const saved = id ? await this.get(id) : null;
    if (!saved) throw new Error('Заявка сохранена, но не прочитана');
    return saved;
  }

  async setStatus(bookingId, status) {
    if (!Object.hasOwn(STATUS_LABELS, status)) throw new Error(`Неизвестный статус: ${status}`);
    const result = await this.db
      .prepare('UPDATE bookings SET status = ? WHERE id = ?')
      .bind(status, bookingId)
      .run();
    if (!result?.success) throw new Error('D1 не обновила заявку');
    if ((result.meta?.changes ?? 0) === 0) throw new BookingNotFoundError(String(bookingId));
    return await this.get(bookingId);
  }

  async deleteUserData(userId) {
    const result = await this.db.prepare('DELETE FROM bookings WHERE user_id = ?').bind(userId).run();
    if (!result?.success) throw new Error('D1 не удалила данные');
    return result.meta?.changes ?? 0;
  }

  async getDialog(userId) {
    const row = await this.db
      .prepare('SELECT * FROM dialogs WHERE user_id = ?')
      .bind(userId)
      .first();
    if (!row) return emptyDialog(userId);
    return {
      userId: row.user_id,
      step: row.step,
      serviceId: row.service_id,
      date: row.date,
      time: row.time,
      name: row.name,
      phone: row.phone,
    };
  }

  async saveDialog(dialog) {
    const result = await this.db
      .prepare(
        `INSERT INTO dialogs
           (user_id, step, service_id, date, time, name, phone, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           step = excluded.step, service_id = excluded.service_id,
           date = excluded.date, time = excluded.time,
           name = excluded.name, phone = excluded.phone, updated_at = excluded.updated_at`,
      )
      .bind(
        dialog.userId,
        dialog.step,
        dialog.serviceId || '',
        dialog.date || '',
        dialog.time || '',
        dialog.name || '',
        dialog.phone || '',
        new Date().toISOString(),
      )
      .run();
    if (!result?.success) throw new Error('D1 не сохранила черновик');
  }

  async clearDialog(userId) {
    const result = await this.db.prepare('DELETE FROM dialogs WHERE user_id = ?').bind(userId).run();
    if (!result?.success) throw new Error('D1 не удалила черновик');
  }

  async listAdmins() {
    const { results } = await this.db.prepare('SELECT user_id FROM admins ORDER BY user_id').all();
    return (results || []).map((row) => Number(row.user_id));
  }

  async addAdmin(userId) {
    const result = await this.db
      .prepare(
        `INSERT INTO admins (slot, user_id, created_at)
         SELECT 1, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM admins)`,
      )
      .bind(userId, new Date().toISOString())
      .run();
    if (!result?.success) throw new Error('D1 не сохранила мастера');
    return (result.meta?.changes ?? 0) > 0;
  }

  async recordUpdate(updateId, ok) {
    await this.db
      .prepare(
        `INSERT INTO runtime_events (id, last_update_id, last_update_at, last_ok)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           last_update_id = excluded.last_update_id,
           last_update_at = excluded.last_update_at,
           last_ok = excluded.last_ok`,
      )
      .bind(updateId ?? null, new Date().toISOString(), ok ? 1 : 0)
      .run();
  }

  async diagnostics() {
    const bookings = await this.db
      .prepare('SELECT status, COUNT(*) AS count FROM bookings GROUP BY status')
      .all();
    const dialogs = await this.db.prepare("SELECT COUNT(*) AS count FROM dialogs WHERE step != 'idle'").first();
    const admins = await this.db.prepare('SELECT COUNT(*) AS count FROM admins').first();
    const event = await this.db.prepare('SELECT * FROM runtime_events WHERE id = 1').first();
    const byStatus = {};
    for (const row of bookings.results || []) byStatus[row.status] = Number(row.count);
    const active = ACTIVE_STATUSES.reduce((sum, status) => sum + (byStatus[status] || 0), 0);
    return {
      bookings: { total: Object.values(byStatus).reduce((sum, count) => sum + count, 0), active, byStatus },
      drafts: Number(dialogs?.count || 0),
      admins: Number(admins?.count || 0),
      lastUpdate: event
        ? { id: event.last_update_id, at: event.last_update_at, ok: Boolean(event.last_ok) }
        : null,
    };
  }
}
