// Диалог записи, не зависящий от Telegram. Адаптер получает Turn и отправляет
// его сообщения. Состояние диалога хранится в D1, а не в памяти воркера.

import {
  DEFAULT_TIMEZONE,
  DEFAULT_WORKSHOP,
  SERVICES,
  STATUS_CANCELLED,
  STATUS_CONFIRMED,
  STATUS_LABELS,
  STATUS_NEW,
} from './config.js';
import {
  availableDates,
  availableTimes,
  dayLabel,
  parseDay,
  parseMinutes,
} from './slots.js';
import { BookingNotFoundError, SlotTakenError } from './storage.js';

const ADMIN_PAGE_SIZE = 8;
const SLOT_LABELS = { [STATUS_NEW]: 'новая', [STATUS_CONFIRMED]: 'подтверждена', [STATUS_CANCELLED]: 'отменена' };

function button(text, data) {
  return { text, data };
}

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  if (digits.length === 11 && (digits[0] === '8' || digits[0] === '7')) return `+7${digits.slice(1)}`;
  if (digits.length === 10) return `+7${digits}`;
  return `+${digits}`;
}

function validName(raw) {
  const stripped = String(raw || '').trim();
  const letters = [...stripped].filter((ch) => ch.toLowerCase() !== ch.toUpperCase()).length;
  return stripped.length >= 2 && stripped.length <= 60 && letters >= 2;
}

function constantTimeEqual(left, right) {
  const a = new TextEncoder().encode(String(left));
  const b = new TextEncoder().encode(String(right));
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return diff === 0;
}

function setDialog(dialog, fields) {
  Object.assign(dialog, fields);
}

export class Engine {
  constructor(storage, options = {}) {
    this.storage = storage;
    this.adminIds = new Set([...(options.adminIds || [])].map(Number).filter(Number.isFinite));
    this.workshop = options.workshop || DEFAULT_WORKSHOP;
    this.timezone = options.timezone || DEFAULT_TIMEZONE;
    this.nowFn = options.nowFn || (() => new Date());
    this.services = options.services || SERVICES;
    this.serviceMap = new Map(this.services.map((service) => [service.id, service]));
    this.ownerClaimCode = options.ownerClaimCode || '';
  }

  now() {
    return this.nowFn();
  }

  serviceTitle(serviceId) {
    return this.serviceMap.get(serviceId)?.title || 'Услуга';
  }

  reply(turn, text, buttons = []) {
    turn.messages.push({ text, buttons });
  }

  notify(turn, userId, text, buttons = []) {
    turn.notifications.push({ userId, message: { text, buttons } });
  }

  notifyAdmins(turn, text, buttons = []) {
    for (const adminId of [...this.adminIds].sort((a, b) => a - b)) {
      this.notify(turn, adminId, text, buttons);
    }
  }

  startTurn(turn, userId, dialog, intro = null) {
    setDialog(dialog, { step: 'idle', serviceId: '', date: '', time: '', name: '', phone: '' });
    const rows = [];
    let row = [];
    for (const service of this.services) {
      row.push(button(`${service.title} · ${service.durationMin} мин`, `svc:${service.id}`));
      if (row.length === 2) {
        rows.push(row);
        row = [];
      }
    }
    if (row.length) rows.push(row);
    rows.push([button('Мои записи', 'my')]);
    const text =
      intro ||
      `Здравствуйте! Это бот ${this.workshop}. Запишу вас на услугу: выберите, что нужно сделать.`;
    this.reply(turn, text, rows);
  }

  datesButtons(days) {
    const rows = [];
    let row = [];
    for (const day of days) {
      row.push(button(dayLabel(day), `date:${day}`));
      if (row.length === 2) {
        rows.push(row);
        row = [];
      }
    }
    if (row.length) rows.push(row);
    rows.push([button('К услугам', 'start')]);
    return rows;
  }

  async showDates(turn, service, dialog, prefix = '') {
    const days = availableDates(this.now(), service.durationMin, await this.storage.listActive(), this.timezone);
    if (!days.length) {
      setDialog(dialog, { step: 'idle', date: '', time: '', name: '', phone: '' });
      this.reply(
        turn,
        'На ближайшие две недели свободных окон нет. Напишите мастеру или попробуйте позже.',
        [[button('К услугам', 'start')]],
      );
      return;
    }
    setDialog(dialog, { step: 'choose_date', date: '', time: '', name: '', phone: '' });
    const lines = [`${service.title} · ${service.durationMin} мин`];
    if (service.note) lines.push(service.note);
    lines.push('', 'Выберите день:');
    const text = (prefix ? `${prefix}\n\n` : '') + lines.join('\n');
    this.reply(turn, text, this.datesButtons(days));
  }

  timesButtons(slots) {
    const rows = [];
    let row = [];
    for (const slot of slots) {
      row.push(button(slot, `time:${slot}`));
      if (row.length === 3) {
        rows.push(row);
        row = [];
      }
    }
    if (row.length) rows.push(row);
    rows.push([button('Другой день', 'back:dates')]);
    return rows;
  }

  async showTimes(turn, service, dialog, prefix = '') {
    const day = parseDay(dialog.date);
    if (!day) {
      await this.showDates(turn, service, dialog, prefix);
      return;
    }
    const slots = availableTimes(
      day,
      service.durationMin,
      await this.storage.listActive(),
      this.now(),
      this.timezone,
    );
    if (!slots.length) {
      await this.showDates(
        turn,
        service,
        dialog,
        prefix || 'На этот день свободных окон уже нет. Выберите другой день.',
      );
      return;
    }
    setDialog(dialog, { step: 'choose_time', time: '', name: '', phone: '' });
    const text =
      (prefix ? `${prefix}\n\n` : '') +
      `${dayLabel(day)}. Свободное время:\nВремя указано по часовому поясу мастерской.`;
    this.reply(turn, text, this.timesButtons(slots));
  }

  summary(dialog) {
    const day = parseDay(dialog.date);
    const when = day ? dayLabel(day) : dialog.date;
    const service = this.serviceMap.get(dialog.serviceId);
    return (
      'Проверьте заявку:\n\n' +
      `Услуга: ${service ? service.title : 'Услуга'}\n` +
      `Когда: ${when}, ${dialog.time}\n` +
      `Мастерская: ${this.workshop}\n` +
      `Имя: ${dialog.name}\n` +
      `Телефон: ${dialog.phone}\n\n` +
      'Окно закрепится после нажатия «Подтвердить запись».'
    );
  }

  confirmButtons() {
    return [
      [button('Подтвердить запись', 'confirm')],
      [button('Изменить время', 'back:time'), button('Начать заново', 'start')],
    ];
  }

  async adminOverview(turn, prefix = '', offset = 0) {
    const active = await this.storage.listActive();
    if (!active.length) {
      this.reply(
        turn,
        (prefix ? `${prefix}\n\n` : '') + 'Активных заявок нет.',
        [[button('Обновить', 'adm:list')]],
      );
      return;
    }
    const pages = Math.max(1, Math.ceil(active.length / ADMIN_PAGE_SIZE));
    let page = Math.floor(Math.max(0, Number(offset) || 0) / ADMIN_PAGE_SIZE);
    if (page >= pages) page = pages - 1;
    const pageActive = active.slice(page * ADMIN_PAGE_SIZE, (page + 1) * ADMIN_PAGE_SIZE);
    const blocks = [];
    const buttons = [];
    for (const booking of pageActive) {
      const day = parseDay(booking.date);
      const when = day ? dayLabel(day) : booking.date;
      blocks.push(
        `№${booking.id} · ${this.serviceTitle(booking.serviceId)} · ${SLOT_LABELS[booking.status] || booking.status}\n` +
          `${when}, ${booking.time}\n${booking.name}, ${booking.phone}`,
      );
      if (booking.status === STATUS_NEW) {
        buttons.push([
          button(`Подтвердить №${booking.id}`, `adm:confirm:${booking.id}`),
          button(`Отменить №${booking.id}`, `adm:cancel:${booking.id}`),
        ]);
      } else {
        buttons.push([button(`Отменить №${booking.id}`, `adm:cancel:${booking.id}`)]);
      }
    }
    const nav = [];
    if (pages > 1) {
      nav.push(
        page > 0
          ? button('Назад', `adm:list:${page * ADMIN_PAGE_SIZE - ADMIN_PAGE_SIZE}`)
          : button('Назад', 'adm:list:0'),
      );
      nav.push(button(`Стр. ${page + 1}/${pages}`, `adm:list:${page * ADMIN_PAGE_SIZE}`));
      nav.push(
        page + 1 < pages
          ? button('Дальше', `adm:list:${(page + 1) * ADMIN_PAGE_SIZE}`)
          : button('Дальше', `adm:list:${page * ADMIN_PAGE_SIZE}`),
      );
    }
    buttons.push(nav.length ? [...nav, button('Обновить', 'adm:list')] : [button('Обновить', 'adm:list')]);
    const heading = pages > 1 ? `Заявки мастерской · страница ${page + 1} из ${pages}` : 'Заявки мастерской';
    const text = (prefix ? `${prefix}\n\n` : '') + heading + '\n\n' + blocks.join('\n\n');
    this.reply(turn, text, buttons);
  }

  async myTurn(turn, userId, dialog) {
    setDialog(dialog, { step: 'idle', serviceId: '', date: '', time: '', name: '', phone: '' });
    const bookings = (await this.storage.listForUser(userId)).filter((booking) => booking.status !== STATUS_CANCELLED);
    if (!bookings.length) {
      this.reply(turn, 'У вас пока нет активных записей.', [[button('Записаться', 'start')]]);
      return;
    }
    const blocks = [];
    const buttons = [];
    for (const booking of bookings) {
      const day = parseDay(booking.date);
      const when = day ? dayLabel(day) : booking.date;
      const status = SLOT_LABELS[booking.status] || booking.status;
      blocks.push(
        `№${booking.id} · ${this.serviceTitle(booking.serviceId)}\n${when}, ${booking.time} · ${status}`,
      );
      buttons.push([button(`Отменить запись №${booking.id}`, `cancel:${booking.id}`)]);
    }
    buttons.push([button('Записаться ещё', 'start')]);
    this.reply(turn, 'Ваши активные записи:\n\n' + blocks.join('\n\n'), buttons);
  }

  async persistDialog(dialog) {
    if (
      dialog.step !== 'idle' ||
      dialog.serviceId ||
      dialog.date ||
      dialog.time ||
      dialog.name ||
      dialog.phone
    ) {
      await this.storage.saveDialog(dialog);
    } else {
      await this.storage.clearDialog(dialog.userId);
    }
  }

  async handleText(userId, text) {
    const turn = { messages: [], notifications: [] };
    const dialog = await this.storage.getDialog(userId);
    const raw = String(text || '').trim();
    const command = raw.startsWith('/') ? raw.split(/\s+/)[0].split('@')[0].toLowerCase() : '';

    if (command === '/start') {
      this.startTurn(turn, userId, dialog);
    } else if (command === '/help') {
      this.reply(
        turn,
        'Помогу записаться в мастерскую.\n/start - новая запись\n/my - мои записи\n' +
          '/cancel - убрать черновик\n/forget - удалить мои данные\n\nВремя указано по часовому поясу мастерской.',
        [[button('Начать запись', 'start')]],
      );
    } else if (command === '/my') {
      await this.myTurn(turn, userId, dialog);
    } else if (command === '/cancel') {
      if (dialog.step !== 'idle') {
        setDialog(dialog, { step: 'idle', serviceId: '', date: '', time: '', name: '', phone: '' });
        this.reply(turn, 'Черновик записи удалён. /start - новая запись, /my - ваши записи.');
      } else {
        this.reply(turn, 'Сейчас нечего отменять. /start - новая запись, /my - ваши записи.');
      }
    } else if (command === '/forget') {
      const removed = await this.storage.deleteUserData(userId);
      setDialog(dialog, { step: 'idle', serviceId: '', date: '', time: '', name: '', phone: '' });
      this.reply(turn, `Готово. Удалено записей: ${removed}. Имя и телефон тоже удалены из базы.`, [
        [button('Начать заново', 'start')],
      ]);
    } else if (command === '/admin') {
      if (this.adminIds.has(userId)) await this.adminOverview(turn);
      else this.reply(turn, 'Команда доступна только мастеру.');
    } else if (command === '/owner') {
      await this.handleOwnerClaim(turn, userId, raw);
    } else if (command) {
      this.reply(turn, 'Неизвестная команда. /help покажет, что я умею.');
    } else if (dialog.step === 'idle') {
      this.reply(
        turn,
        'Я не понял сообщение. Выберите вариант на кнопках или отправьте /start.',
        [[button('Начать запись', 'start')]],
      );
    } else if (dialog.step === 'name') {
      if (!validName(raw)) {
        this.reply(turn, 'Напишите имя от 2 до 60 букв. Можно с пробелом: Анна Петрова.');
      } else {
        setDialog(dialog, { name: raw.slice(0, 60), step: 'phone' });
        this.reply(
          turn,
          `Спасибо, ${dialog.name}. Теперь оставьте телефон для связи: 10-11 цифр, можно с +7. Например, +7 913 000-00-00.`,
        );
      }
    } else if (dialog.step === 'phone') {
      const phone = normalizePhone(raw);
      if (!phone) {
        this.reply(turn, 'Не получается разобрать номер. Напишите 10-15 цифр, можно с +7. Например, +7 913 000-00-00.');
      } else {
        setDialog(dialog, { phone, step: 'confirm' });
        this.reply(turn, this.summary(dialog), this.confirmButtons());
      }
    } else if (dialog.step === 'confirm') {
      this.reply(turn, 'Нажмите «Подтвердить запись» на кнопке выше или отправьте /cancel.', this.confirmButtons());
    } else {
      this.reply(turn, 'Выберите вариант на кнопках выше или отправьте /cancel.');
    }

    await this.persistDialog(dialog);
    return turn;
  }

  async handleOwnerClaim(turn, userId, raw) {
    const code = raw.split(/\s+/)[1] || '';
    if (!this.ownerClaimCode) {
      this.reply(turn, 'Привязка мастера не настроена.');
      return;
    }
    if (this.adminIds.size > 0) {
      this.reply(turn, 'Мастер уже назначен. Повторная привязка не нужна.');
      return;
    }
    if (!code || !constantTimeEqual(code, this.ownerClaimCode)) {
      this.reply(turn, 'Код привязки не подошёл.');
      return;
    }
    const added = await this.storage.addAdmin(userId);
    if (!added) {
      this.reply(turn, 'Мастер уже назначен. Повторная привязка не нужна.');
      return;
    }
    this.adminIds.add(userId);
    this.reply(turn, 'Готово. Вы назначены мастером. Открыть журнал: /admin.');
  }

  async handleCallback(userId, data) {
    const turn = { messages: [], notifications: [] };
    const dialog = await this.storage.getDialog(userId);
    const raw = String(data || '');
    const separator = raw.indexOf(':');
    const head = separator === -1 ? raw : raw.slice(0, separator);
    const payload = separator === -1 ? '' : raw.slice(separator + 1);
    const service = this.serviceMap.get(dialog.serviceId);

    if (head === 'start') {
      this.startTurn(turn, userId, dialog);
    } else if (head === 'my') {
      await this.myTurn(turn, userId, dialog);
    } else if (head === 'svc') {
      const chosen = this.serviceMap.get(payload);
      if (!chosen) {
        this.reply(turn, 'Услуга не найдена. /start - начать заново.');
      } else {
        setDialog(dialog, {
          step: 'choose_date',
          serviceId: chosen.id,
          date: '',
          time: '',
          name: '',
          phone: '',
        });
        await this.showDates(turn, chosen, dialog);
      }
    } else if (head === 'back') {
      if (!service) {
        this.reply(turn, 'Кнопка уже неактуальна. Отправьте /start, чтобы начать заново.');
      } else if (payload === 'dates') {
        await this.showDates(turn, service, dialog);
      } else if (payload === 'time' && parseDay(dialog.date)) {
        await this.showTimes(turn, service, dialog);
      } else if (payload === 'services') {
        this.startTurn(turn, userId, dialog);
      } else {
        this.reply(turn, 'Кнопка уже неактуальна. Отправьте /start.');
      }
    } else if (head === 'date') {
      if (!service) {
        this.reply(turn, 'Кнопка уже неактуальна. Отправьте /start, чтобы начать заново.');
      } else {
        const day = parseDay(payload);
        const days = availableDates(this.now(), service.durationMin, await this.storage.listActive(), this.timezone);
        if (!day || !days.includes(day)) {
          setDialog(dialog, { step: 'choose_date', date: '', time: '', name: '', phone: '' });
          if (days.length) {
            this.reply(turn, 'Этот день уже недоступен. Выберите другой:', this.datesButtons(days));
          } else {
            setDialog(dialog, { step: 'idle' });
            this.reply(turn, 'Свободных окон на ближайшие две недели нет.', [[button('К услугам', 'start')]]);
          }
        } else {
          setDialog(dialog, { date: day, time: '', name: '', phone: '' });
          await this.showTimes(turn, service, dialog);
        }
      }
    } else if (head === 'time') {
      if (!service || !parseDay(dialog.date)) {
        this.reply(turn, 'Кнопка уже неактуальна. Отправьте /start, чтобы начать заново.');
      } else {
        const day = parseDay(dialog.date);
        const slots = availableTimes(
          day,
          service.durationMin,
          await this.storage.listActive(),
          this.now(),
          this.timezone,
        );
        if (!slots.includes(payload) || parseMinutes(payload) === null) {
          await this.showTimes(turn, service, dialog, 'Это время уже недоступно. Выберите другое.');
        } else {
          setDialog(dialog, { step: 'name', time: payload, name: '', phone: '' });
          this.reply(turn, `Вы выбрали ${dayLabel(day)}, ${payload}. Как к вам обращаться? Напишите имя.`);
        }
      }
    } else if (head === 'confirm') {
      if (payload) {
        this.reply(turn, 'Кнопка уже неактуальна. Отправьте /start, чтобы начать заново.');
      } else if (
        dialog.step !== 'confirm' ||
        !service ||
        !dialog.serviceId ||
        !dialog.date ||
        !dialog.time ||
        !dialog.name ||
        !dialog.phone
      ) {
        this.reply(
          turn,
          'Черновик заявки устарел. Отправьте /start и выберите время заново.',
          [[button('Начать запись', 'start')]],
        );
      } else {
        try {
          const saved = await this.storage.addBooking({
            userId,
            serviceId: dialog.serviceId,
            date: dialog.date,
            time: dialog.time,
            durationMin: service.durationMin,
            name: dialog.name,
            phone: dialog.phone,
          });
          setDialog(dialog, { step: 'idle', serviceId: '', date: '', time: '', name: '', phone: '' });
          const day = parseDay(saved.date);
          const when = day ? dayLabel(day) : saved.date;
          this.reply(
            turn,
            `Заявка №${saved.id} создана.\n\n${service.title}\n${when}, ${saved.time}\n${this.workshop}\n\n` +
              'Мастер подтвердит запись, и я пришлю сообщение.',
            [[button('Записаться ещё', 'start'), button('Мои записи', 'my')]],
          );
          this.notifyAdmins(
            turn,
            `Новая заявка №${saved.id}\n${service.title}, ${when}, ${saved.time}\n` +
              `Имя: ${saved.name}\nТелефон: ${saved.phone}`,
            [[
              button(`Подтвердить №${saved.id}`, `adm:confirm:${saved.id}`),
              button(`Отменить №${saved.id}`, `adm:cancel:${saved.id}`),
            ]],
          );
        } catch (error) {
          if (!(error instanceof SlotTakenError)) throw error;
          setDialog(dialog, { step: 'choose_time', time: '', name: '', phone: '' });
          await this.showTimes(turn, service, dialog, 'Это время только что заняли. Выберите другое.');
        }
      }
    } else if (head === 'cancel' && /^\d+$/.test(payload)) {
      let booking = null;
      try {
        booking = await this.storage.get(Number(payload));
      } catch {
        booking = null;
      }
      if (!booking || booking.userId !== userId) {
        this.reply(turn, 'Запись не найдена.', [[button('Мои записи', 'my')]]);
      } else if (booking.status === STATUS_CANCELLED) {
        this.reply(turn, `Запись №${booking.id} уже отменена.`, [[button('Мои записи', 'my')]]);
      } else {
        await this.storage.setStatus(booking.id, STATUS_CANCELLED);
        const day = parseDay(booking.date);
        const when = day ? dayLabel(day) : booking.date;
        this.notifyAdmins(
          turn,
          `Клиент отменил запись №${booking.id}: ${this.serviceTitle(booking.serviceId)}, ${when}, ${booking.time}.`,
          [[button('Открыть журнал', 'adm:list')]],
        );
        this.reply(turn, `Запись №${booking.id} отменена.`, [
          [button('Мои записи', 'my'), button('Записаться ещё', 'start')],
        ]);
      }
    } else if (head === 'adm') {
      if (!this.adminIds.has(userId)) {
        this.reply(turn, 'Действие доступно только мастеру.');
      } else if (payload === '' || payload === 'list') {
        await this.adminOverview(turn);
      } else if (payload.startsWith('list:')) {
        await this.adminOverview(turn, '', Number(payload.slice(5)));
      } else {
        const adminSep = payload.indexOf(':');
        const action = adminSep === -1 ? payload : payload.slice(0, adminSep);
        const bookingId = adminSep === -1 ? '' : payload.slice(adminSep + 1);
        if ((action === 'confirm' || action === 'cancel') && /^\d+$/.test(bookingId)) {
          await this.handleAdminAction(turn, action, Number(bookingId));
        } else {
          this.reply(turn, 'Неизвестное действие мастера.');
        }
      }
    } else {
      this.reply(turn, 'Кнопка уже неактуальна. Отправьте /start, чтобы начать заново.');
    }

    await this.persistDialog(dialog);
    return turn;
  }

  async handleAdminAction(turn, action, bookingId) {
    let booking = null;
    try {
      booking = await this.storage.get(bookingId);
    } catch {
      booking = null;
    }
    if (!booking) {
      this.reply(turn, `Заявка №${bookingId} не найдена.`);
      return;
    }
    const title = this.serviceTitle(booking.serviceId);
    const day = parseDay(booking.date);
    const when = day ? dayLabel(day) : booking.date;
    if (booking.status === STATUS_CANCELLED) {
      await this.adminOverview(turn, `Заявка №${bookingId} уже отменена. Подтвердить её нельзя.`);
      return;
    }
    if (action === 'confirm') {
      if (booking.status === STATUS_CONFIRMED) {
        await this.adminOverview(turn, `Заявка №${bookingId} уже подтверждена.`);
        return;
      }
      try {
        await this.storage.setStatus(bookingId, STATUS_CONFIRMED);
      } catch (error) {
        if (!(error instanceof BookingNotFoundError)) throw error;
        this.reply(turn, `Заявка №${bookingId} не найдена.`);
        return;
      }
      this.notify(
        turn,
        booking.userId,
        `Мастер подтвердил вашу запись №${bookingId}.\n\n${title}\n${when}, ${booking.time}\n${this.workshop}\n\nЖдём вас.`,
        [[button('Мои записи', 'my')]],
      );
      await this.adminOverview(turn, `Заявка №${bookingId} подтверждена. Клиент получит уведомление.`);
      return;
    }
    if (action === 'cancel') {
      try {
        await this.storage.setStatus(bookingId, STATUS_CANCELLED);
      } catch (error) {
        if (!(error instanceof BookingNotFoundError)) throw error;
        this.reply(turn, `Заявка №${bookingId} не найдена.`);
        return;
      }
      this.notify(
        turn,
        booking.userId,
        `Мастер отменил запись №${bookingId} (${title}, ${when}, ${booking.time}).\n` +
          'Выберите другое время или напишите мастеру.',
        [[button('Записаться снова', 'start'), button('Мои записи', 'my')]],
      );
      await this.adminOverview(turn, `Заявка №${bookingId} отменена. Клиент получит уведомление.`);
    }
  }
}

export { normalizePhone, validName };
