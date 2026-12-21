"""Диалог записи, не зависящий от Telegram.

Движок получает пользователя, текст или callback-кнопку и возвращает сообщения
для отправки. Telegram-адаптер и веб-песочница вызывают одни и те же методы.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from typing import Callable, Iterable

from .config import (
    DATES_SHOWN,
    DEFAULT_TIMEZONE,
    DEFAULT_WORKSHOP,
    SERVICES,
    Service,
)
from .models import (
    ACTIVE_STATUSES,
    STATUS_CANCELLED,
    STATUS_CONFIRMED,
    STATUS_LABELS,
    STATUS_NEW,
    Booking,
)
from .slots import available_dates, available_times, day_label, local_now, parse_day
from .storage import BookingNotFound, SlotTakenError


@dataclass(frozen=True)
class Button:
    text: str
    data: str


@dataclass
class Outgoing:
    text: str
    buttons: list[list[Button]] = field(default_factory=list)


@dataclass
class Notification:
    user_id: int
    message: Outgoing


@dataclass
class Turn:
    messages: list[Outgoing] = field(default_factory=list)
    notifications: list[Notification] = field(default_factory=list)


@dataclass
class _Dialog:
    step: str = "idle"
    service_id: str = ""
    date: str = ""
    time: str = ""
    name: str = ""
    phone: str = ""


def normalize_phone(raw: str) -> str | None:
    """Российские номера приводим к +7XXXXXXXXXX, остальные к +<цифры>."""
    digits = re.sub(r"\D", "", raw or "")
    if not 10 <= len(digits) <= 15:
        return None
    if len(digits) == 11 and digits[0] == "8":
        return "+7" + digits[1:]
    if len(digits) == 11 and digits[0] == "7":
        return "+7" + digits[1:]
    if len(digits) == 10:
        return "+7" + digits
    return "+" + digits


def _valid_name(raw: str) -> bool:
    stripped = raw.strip()
    return 2 <= len(stripped) <= 60 and sum(ch.isalpha() for ch in stripped) >= 2


class Engine:
    def __init__(
        self,
        storage,
        *,
        admin_ids: Iterable[int] = (),
        now_fn: Callable[[], object] | None = None,
        workshop: str = DEFAULT_WORKSHOP,
        timezone: str = DEFAULT_TIMEZONE,
        services: Iterable[Service] = SERVICES,
    ) -> None:
        self.storage = storage
        self.admin_ids = set(admin_ids)
        self.workshop = workshop
        self.timezone = timezone
        self._now_fn = now_fn or (lambda: local_now(self.timezone))
        self._services = {service.id: service for service in services}
        self._dialogs: dict[int, _Dialog] = {}

    # ------------------------------------------------------------------ helpers
    def _now(self):
        return self._now_fn()

    def _service_title(self, service_id: str) -> str:
        service = self._services.get(service_id)
        return service.title if service else "Услуга"

    def _reply(self, turn: Turn, text: str, buttons: list[list[Button]] | None = None) -> None:
        turn.messages.append(Outgoing(text=text, buttons=buttons or []))

    def _notify(self, turn: Turn, user_id: int, text: str, buttons: list[list[Button]] | None = None) -> None:
        turn.notifications.append(Notification(user_id, Outgoing(text=text, buttons=buttons or [])))

    def _notify_admins(self, turn: Turn, text: str, buttons: list[list[Button]] | None = None) -> None:
        for admin_id in sorted(self.admin_ids):
            self._notify(turn, admin_id, text, buttons)

    def _start_turn(self, turn: Turn, user_id: int, intro: str | None = None) -> None:
        self._dialogs.pop(user_id, None)
        rows: list[list[Button]] = []
        row: list[Button] = []
        for service in self._services.values():
            row.append(Button(f"{service.title} · {service.duration_min} мин", f"svc:{service.id}"))
            if len(row) == 2:
                rows.append(row)
                row = []
        if row:
            rows.append(row)
        rows.append([Button("Мои записи", "my")])
        text = intro or (
            f"Здравствуйте! Это бот {self.workshop}. Запишу вас на услугу: выберите, что нужно сделать."
        )
        self._reply(turn, text, rows)

    def _dates_buttons(self, days: list[date]) -> list[list[Button]]:
        rows: list[list[Button]] = []
        row: list[Button] = []
        for day in days:
            row.append(Button(day_label(day), f"date:{day.isoformat()}"))
            if len(row) == 2:
                rows.append(row)
                row = []
        if row:
            rows.append(row)
        rows.append([Button("К услугам", "start")])
        return rows

    def _show_dates(self, turn: Turn, service: Service, dialog: _Dialog, prefix: str = "") -> None:
        days = available_dates(self._now(), service.duration_min, self.storage.list_active())
        if not days:
            dialog.step = "idle"
            self._reply(
                turn,
                "На ближайшие две недели свободных окон нет. Напишите мастеру или попробуйте позже.",
                [[Button("К услугам", "start")]],
            )
            return
        dialog.step = "choose_date"
        dialog.date = dialog.time = dialog.name = dialog.phone = ""
        lines = [f"{service.title} · {service.duration_min} мин"]
        if service.note:
            lines.append(service.note)
        lines.append("")
        lines.append("Выберите день:")
        text = (prefix + "\n\n" if prefix else "") + "\n".join(lines)
        self._reply(turn, text, self._dates_buttons(days))

    def _times_buttons(self, slots: list[str]) -> list[list[Button]]:
        rows: list[list[Button]] = []
        row: list[Button] = []
        for slot in slots:
            row.append(Button(slot, f"time:{slot}"))
            if len(row) == 3:
                rows.append(row)
                row = []
        if row:
            rows.append(row)
        rows.append([Button("Другой день", "back:dates")])
        return rows

    def _show_times(self, turn: Turn, service: Service, dialog: _Dialog, prefix: str = "") -> None:
        day = parse_day(dialog.date)
        if day is None:
            self._show_dates(turn, service, dialog)
            return
        slots = available_times(day, service.duration_min, self.storage.list_active(), self._now())
        if not slots:
            self._show_dates(
                turn, service, dialog,
                prefix=prefix or "На этот день свободных окон уже нет. Выберите другой день.",
            )
            return
        dialog.step = "choose_time"
        dialog.time = dialog.name = dialog.phone = ""
        text = (prefix + "\n\n" if prefix else "") + f"{day_label(day)}. Свободное время:\nВремя указано по часовому поясу мастерской."
        self._reply(turn, text, self._times_buttons(slots))

    def _summary(self, dialog: _Dialog) -> str:
        day = parse_day(dialog.date)
        when = day_label(day) if day else dialog.date
        service = self._services.get(dialog.service_id)
        title = service.title if service else "Услуга"
        return (
            "Проверьте заявку:\n\n"
            f"Услуга: {title}\n"
            f"Когда: {when}, {dialog.time}\n"
            f"Мастерская: {self.workshop}\n"
            f"Имя: {dialog.name}\n"
            f"Телефон: {dialog.phone}\n\n"
            "Окно закрепится после нажатия «Подтвердить запись»."
        )

    def _confirm_buttons(self) -> list[list[Button]]:
        return [
            [Button("Подтвердить запись", "confirm")],
            [Button("Изменить время", "back:time"), Button("Начать заново", "start")],
        ]

    def _admin_overview(self, turn: Turn, prefix: str = "") -> None:
        active = self.storage.list_active()
        if not active:
            self._reply(
                turn,
                (prefix + "\n\n" if prefix else "") + "Активных заявок нет.",
                [[Button("Обновить", "adm:list")]],
            )
            return
        blocks: list[str] = []
        buttons: list[list[Button]] = []
        for booking in active:
            day = parse_day(booking.date)
            when = day_label(day) if day else booking.date
            blocks.append(
                f"№{booking.id} · {self._service_title(booking.service_id)} · {STATUS_LABELS.get(booking.status, booking.status)}\n"
                f"{when}, {booking.time}\n"
                f"{booking.name}, {booking.phone}"
            )
            if booking.status == STATUS_NEW:
                buttons.append([
                    Button(f"Подтвердить №{booking.id}", f"adm:confirm:{booking.id}"),
                    Button(f"Отменить №{booking.id}", f"adm:cancel:{booking.id}"),
                ])
            else:
                buttons.append([Button(f"Отменить №{booking.id}", f"adm:cancel:{booking.id}")])
        buttons.append([Button("Обновить", "adm:list")])
        text = (prefix + "\n\n" if prefix else "") + "Заявки мастерской\n\n" + "\n\n".join(blocks)
        self._reply(turn, text, buttons)

    def _my_turn(self, turn: Turn, user_id: int) -> None:
        self._dialogs.pop(user_id, None)
        bookings = [
            booking
            for booking in self.storage.list_for_user(user_id)
            if booking.status != STATUS_CANCELLED
        ]
        if not bookings:
            self._reply(turn, "У вас пока нет активных записей.", [[Button("Записаться", "start")]])
            return
        blocks = []
        buttons: list[list[Button]] = []
        for booking in bookings:
            day = parse_day(booking.date)
            when = day_label(day) if day else booking.date
            status = STATUS_LABELS.get(booking.status, booking.status)
            blocks.append(f"№{booking.id} · {self._service_title(booking.service_id)}\n{when}, {booking.time} · {status}")
            buttons.append([Button(f"Отменить запись №{booking.id}", f"cancel:{booking.id}")])
        buttons.append([Button("Записаться ещё", "start")])
        self._reply(turn, "Ваши активные записи:\n\n" + "\n\n".join(blocks), buttons)

    # ------------------------------------------------------------------- public
    def handle_text(self, user_id: int, text: str) -> Turn:
        turn = Turn()
        raw = (text or "").strip()
        command = raw.split()[0].split("@")[0].lower() if raw.startswith("/") else ""

        if command == "/start":
            self._start_turn(turn, user_id)
            return turn
        if command == "/help":
            self._reply(
                turn,
                "Помогу записаться в мастерскую.\n/start - новая запись\n/my - мои записи\n"
                "/cancel - убрать черновик\n/forget - удалить мои данные\n\nВремя указано по часовому поясу мастерской.",
                [[Button("Начать запись", "start")]],
            )
            return turn
        if command == "/my":
            self._my_turn(turn, user_id)
            return turn
        if command == "/cancel":
            if user_id in self._dialogs:
                self._dialogs.pop(user_id, None)
                self._reply(turn, "Черновик записи удалён. /start - новая запись, /my - ваши записи.")
            else:
                self._reply(turn, "Сейчас нечего отменять. /start - новая запись, /my - ваши записи.")
            return turn
        if command == "/forget":
            removed = self.storage.delete_user_data(user_id)
            self._dialogs.pop(user_id, None)
            self._reply(turn, f"Готово. Удалено записей: {removed}. Имя и телефон тоже удалены из базы.", [[Button("Начать заново", "start")]])
            return turn
        if command == "/admin":
            if user_id in self.admin_ids:
                self._admin_overview(turn)
            else:
                self._reply(turn, "Команда доступна только мастеру.")
            return turn
        if command:
            self._reply(turn, "Неизвестная команда. /help покажет, что я умею.")
            return turn

        dialog = self._dialogs.get(user_id)
        if dialog is None or dialog.step == "idle":
            self._reply(turn, "Я не понял сообщение. Выберите вариант на кнопках или отправьте /start.", [[Button("Начать запись", "start")]])
            return turn
        if dialog.step == "name":
            if not _valid_name(raw):
                self._reply(turn, "Напишите имя от 2 до 60 букв. Можно с пробелом: Анна Петрова.")
                return turn
            dialog.name = raw[:60]
            dialog.step = "phone"
            self._reply(turn, f"Спасибо, {dialog.name}. Теперь оставьте телефон для связи: 10-11 цифр, можно с +7. Например, +7 913 000-00-00.")
            return turn
        if dialog.step == "phone":
            phone = normalize_phone(raw)
            if phone is None:
                self._reply(turn, "Не получается разобрать номер. Напишите 10-15 цифр, можно с +7. Например, +7 913 000-00-00.")
                return turn
            dialog.phone = phone
            dialog.step = "confirm"
            self._reply(turn, self._summary(dialog), self._confirm_buttons())
            return turn
        if dialog.step == "confirm":
            self._reply(turn, "Нажмите «Подтвердить запись» на кнопке выше или отправьте /cancel.", self._confirm_buttons())
            return turn
        self._reply(turn, "Выберите вариант на кнопках выше или отправьте /cancel.")
        return turn

    def handle_callback(self, user_id: int, data: str) -> Turn:
        turn = Turn()
        # Формат: action или action:payload. Payload времени сам содержит
        # двоеточие (10:00), поэтому делим только по первому разделителю.
        head, _, payload = (data or "").partition(":")

        if head == "start":
            self._start_turn(turn, user_id)
            return turn
        if head == "my":
            self._my_turn(turn, user_id)
            return turn

        if head == "svc":
            service = self._services.get(payload)
            if service is None:
                self._reply(turn, "Услуга не найдена. /start - начать заново.")
                return turn
            dialog = _Dialog(step="choose_date", service_id=service.id)
            self._dialogs[user_id] = dialog
            self._show_dates(turn, service, dialog)
            return turn

        dialog = self._dialogs.get(user_id)
        service = self._services.get(dialog.service_id) if dialog else None

        if head == "back":
            if dialog is None or service is None:
                self._reply(turn, "Кнопка уже неактуальна. Отправьте /start, чтобы начать заново.")
                return turn
            if payload == "dates":
                self._show_dates(turn, service, dialog)
                return turn
            if payload == "time" and parse_day(dialog.date):
                self._show_times(turn, service, dialog)
                return turn
            if payload == "services":
                self._start_turn(turn, user_id)
                return turn
            self._reply(turn, "Кнопка уже неактуальна. Отправьте /start.")
            return turn

        if head == "date":
            if dialog is None or service is None:
                self._reply(turn, "Кнопка уже неактуальна. Отправьте /start, чтобы начать заново.")
                return turn
            day = parse_day(payload)
            days = available_dates(self._now(), service.duration_min, self.storage.list_active())
            if day is None or day not in days:
                dialog.step = "choose_date"
                dialog.date = dialog.time = dialog.name = dialog.phone = ""
                if days:
                    dialog.step = "choose_date"
                    self._reply(
                        turn,
                        "Этот день уже недоступен. Выберите другой:",
                        self._dates_buttons(days),
                    )
                else:
                    dialog.step = "idle"
                    self._reply(turn, "Свободных окон на ближайшие две недели нет.", [[Button("К услугам", "start")]])
                return turn
            dialog.date = day.isoformat()
            dialog.time = dialog.name = dialog.phone = ""
            self._show_times(turn, service, dialog)
            return turn

        if head == "time":
            if dialog is None or service is None or not parse_day(dialog.date):
                self._reply(turn, "Кнопка уже неактуальна. Отправьте /start, чтобы начать заново.")
                return turn
            chosen = payload
            day = parse_day(dialog.date)
            slots = available_times(day, service.duration_min, self.storage.list_active(), self._now())
            if chosen not in slots:
                self._show_times(turn, service, dialog, prefix="Это время уже недоступно. Выберите другое.")
                return turn
            dialog.time = chosen
            dialog.name = dialog.phone = ""
            dialog.step = "name"
            self._reply(turn, f"Вы выбрали {day_label(day)}, {chosen}. Как к вам обращаться? Напишите имя.")
            return turn

        if head == "confirm":
            if payload:
                self._reply(turn, "Кнопка уже неактуальна. Отправьте /start, чтобы начать заново.")
                return turn
            if dialog is None or dialog.step != "confirm" or service is None or not (
                dialog.service_id and dialog.date and dialog.time and dialog.name and dialog.phone
            ):
                self._reply(turn, "Черновик заявки устарел. Отправьте /start и выберите время заново.", [[Button("Начать запись", "start")]])
                return turn
            booking = Booking(
                id=None, user_id=user_id, service_id=dialog.service_id, date=dialog.date,
                time=dialog.time, duration_min=service.duration_min, name=dialog.name, phone=dialog.phone,
            )
            try:
                saved = self.storage.add_booking(booking)
            except SlotTakenError:
                dialog.step = "choose_time"
                dialog.time = dialog.name = dialog.phone = ""
                self._show_times(turn, service, dialog, prefix="Это время только что заняли. Выберите другое.")
                return turn
            self._dialogs.pop(user_id, None)
            day = parse_day(saved.date)
            when = day_label(day) if day else saved.date
            self._reply(
                turn,
                f"Заявка №{saved.id} создана.\n\n{service.title}\n{when}, {saved.time}\n{self.workshop}\n\n"
                "Мастер подтвердит запись, и я пришлю сообщение.",
                [[Button("Записаться ещё", "start"), Button("Мои записи", "my")]],
            )
            buttons = [[
                Button(f"Подтвердить №{saved.id}", f"adm:confirm:{saved.id}"),
                Button(f"Отменить №{saved.id}", f"adm:cancel:{saved.id}"),
            ]]
            self._notify_admins(
                turn,
                f"Новая заявка №{saved.id}\n{service.title}, {when}, {saved.time}\n"
                f"Имя: {saved.name}\nТелефон: {saved.phone}",
                buttons,
            )
            return turn

        if head == "cancel" and payload.isdigit():
            booking = self.storage.get(int(payload))
            if booking is None or booking.user_id != user_id:
                self._reply(turn, "Запись не найдена.", [[Button("Мои записи", "my")]])
                return turn
            if booking.status == STATUS_CANCELLED:
                self._reply(turn, f"Запись №{booking.id} уже отменена.", [[Button("Мои записи", "my")]])
                return turn
            self.storage.set_status(booking.id, STATUS_CANCELLED)
            day = parse_day(booking.date)
            when = day_label(day) if day else booking.date
            self._notify_admins(
                turn,
                f"Клиент отменил запись №{booking.id}: {self._service_title(booking.service_id)}, {when}, {booking.time}.",
                [[Button("Открыть журнал", "adm:list")]],
            )
            self._reply(
                turn,
                f"Запись №{booking.id} отменена.",
                [[Button("Мои записи", "my"), Button("Записаться ещё", "start")]],
            )
            return turn

        if head == "adm":
            if user_id not in self.admin_ids:
                self._reply(turn, "Действие доступно только мастеру.")
                return turn
            if payload in ("", "list"):
                self._admin_overview(turn)
                return turn
            admin_action, _, booking_id = payload.partition(":")
            if admin_action in ("confirm", "cancel") and booking_id.isdigit():
                self._handle_admin_action(turn, admin_action, int(booking_id))
                return turn
            self._reply(turn, "Неизвестное действие мастера.")
            return turn

        self._reply(turn, "Кнопка уже неактуальна. Отправьте /start, чтобы начать заново.")
        return turn

    def _handle_admin_action(self, turn: Turn, action: str, booking_id: int) -> None:
        try:
            booking = self.storage.get(booking_id)
        except Exception:
            booking = None
        if booking is None:
            self._reply(turn, f"Заявка №{booking_id} не найдена.")
            return
        service_title = self._service_title(booking.service_id)
        day = parse_day(booking.date)
        when = day_label(day) if day else booking.date
        if booking.status == STATUS_CANCELLED:
            self._admin_overview(turn, prefix=f"Заявка №{booking_id} уже отменена. Подтвердить её нельзя.")
            return
        if action == "confirm":
            if booking.status == STATUS_CONFIRMED:
                self._admin_overview(turn, prefix=f"Заявка №{booking_id} уже подтверждена.")
                return
            self.storage.set_status(booking_id, STATUS_CONFIRMED)
            self._notify(
                turn, booking.user_id,
                f"Мастер подтвердил вашу запись №{booking_id}.\n\n{service_title}\n{when}, {booking.time}\n{self.workshop}\n\nЖдём вас.",
                [[Button("Мои записи", "my")]],
            )
            self._admin_overview(turn, prefix=f"Заявка №{booking_id} подтверждена. Клиент получит уведомление.")
            return
        if action == "cancel":
            self.storage.set_status(booking_id, STATUS_CANCELLED)
            self._notify(
                turn, booking.user_id,
                f"Мастер отменил запись №{booking_id} ({service_title}, {when}, {booking.time}).\n"
                "Выберите другое время или напишите мастеру.",
                [[Button("Записаться снова", "start"), Button("Мои записи", "my")]],
            )
            self._admin_overview(turn, prefix=f"Заявка №{booking_id} отменена. Клиент получит уведомление.")
            return

    def is_admin(self, user_id: int) -> bool:
        return user_id in self.admin_ids
