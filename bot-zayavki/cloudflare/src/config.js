// Настройки мастерской. Та же бизнес-логика, что у Python-версии.

export const SERVICES = [
  { id: 'diagnostics', title: 'Диагностика', durationMin: 30, note: 'Осмотр и поиск причины' },
  { id: 'strap', title: 'Замена ремешка', durationMin: 20, note: 'Подберём и установим' },
  { id: 'cleaning', title: 'Чистка механизма', durationMin: 60, note: 'Разборка, чистка, смазка' },
];

export const WORK_INTERVALS = [
  [10 * 60, 13 * 60],
  [14 * 60, 18 * 60],
];
export const SLOT_STEP_MIN = 30;
export const MIN_LEAD_MIN = 30;
export const WORKDAYS = new Set([1, 2, 3, 4, 5, 6]); // понедельник - суббота, как getUTCDay()
export const BOOKING_DAYS_AHEAD = 13;
export const DATES_SHOWN = 5;

export const DEFAULT_WORKSHOP = 'Мастерская «Тихий ключ»';
export const DEFAULT_TIMEZONE = 'Asia/Novosibirsk';

export const STATUS_NEW = 'new';
export const STATUS_CONFIRMED = 'confirmed';
export const STATUS_CANCELLED = 'cancelled';
export const ACTIVE_STATUSES = [STATUS_NEW, STATUS_CONFIRMED];
export const STATUS_LABELS = {
  [STATUS_NEW]: 'новая',
  [STATUS_CONFIRMED]: 'подтверждена',
  [STATUS_CANCELLED]: 'отменена',
};

export const BOT_COMMANDS = [
  { command: 'start', description: 'Новая запись' },
  { command: 'my', description: 'Мои записи' },
  { command: 'cancel', description: 'Убрать черновик' },
  { command: 'help', description: 'Подсказка' },
  { command: 'forget', description: 'Удалить мои данные' },
  { command: 'admin', description: 'Журнал мастера' },
];
