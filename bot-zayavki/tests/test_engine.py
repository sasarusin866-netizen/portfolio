from __future__ import annotations

from datetime import datetime

import pytest
from support import (
    ADMIN_ID,
    CLIENT_ID,
    DAY,
    NOW,
    TZ,
    button_data,
    buttons,
    make_booking,
    make_engine,
    notification_texts,
    texts,
)
from zayavka.engine import normalize_phone
from zayavka.models import Booking
from zayavka.storage import MemoryStorage

PASSWORD_LIKE = "8 (913) 123-45-67"
PHONE = "+79131234567"


def start_dialog(engine, user_id=CLIENT_ID):
    return engine.handle_text(user_id, "/start")


def choose_service(engine, service="diagnostics", user_id=CLIENT_ID, day=DAY):
    engine.handle_callback(user_id, f"svc:{service}")
    return engine.handle_callback(user_id, f"date:{day}")


def choose_time(engine, slot="10:00", user_id=CLIENT_ID, service="diagnostics", day=DAY):
    choose_service(engine, service, user_id, day)
    return engine.handle_callback(user_id, f"time:{slot}")


def reach_confirm(
    engine,
    *,
    user_id=CLIENT_ID,
    service="diagnostics",
    day=DAY,
    slot="10:00",
    name="Анна Петрова",
    phone=PASSWORD_LIKE,
):
    choose_time(engine, slot, user_id, service, day)
    engine.handle_text(user_id, name)
    return engine.handle_text(user_id, phone)


def confirm_booking(engine, **kwargs):
    reach_confirm(engine, **kwargs)
    return engine.handle_callback(kwargs.get("user_id", CLIENT_ID), "confirm")


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("8 (913) 123-45-67", PHONE),
        ("+7 913 123-45-67", PHONE),
        ("79131234567", PHONE),
        ("9131234567", PHONE),
        ("8-913-123-45-67", PHONE),
        ("+7 (913) 123 45 67", PHONE),
        ("+86 138 0013 8000", "+8613800138000"),
        ("12345", None),
        ("1234567890123456", None),
        ("", None),
        ("не телефон", None),
        ("+7 913 123-45-67abc", PHONE),
    ],
)
def test_normalize_phone(raw, expected) -> None:
    assert normalize_phone(raw) == expected


def test_start_shows_services_and_my_bookings() -> None:
    engine = make_engine()
    turn = start_dialog(engine)
    text = texts(turn)
    assert "Мастерская «Тихий ключ»" in text
    assert "выберите" in text.lower()
    data = button_data(turn)
    assert "svc:diagnostics" in data and "svc:strap" in data and "svc:cleaning" in data
    assert "my" in data
    labels = {button.text for button in buttons(turn)}
    assert "Диагностика · 30 мин" in labels
    assert "Замена ремешка · 20 мин" in labels
    assert "Чистка механизма · 60 мин" in labels


def test_full_booking_flow_and_admin_notification() -> None:
    engine = make_engine()
    start_dialog(engine)
    turn = engine.handle_callback(CLIENT_ID, "svc:diagnostics")
    assert "Диагностика · 30 мин" in texts(turn)
    assert "date:2026-03-16" in button_data(turn)
    assert "date:2026-03-17" in button_data(turn)

    turn = engine.handle_callback(CLIENT_ID, "date:2026-03-16")
    assert "пн, 16.03" in texts(turn)
    assert "time:10:00" in button_data(turn)
    assert "time:17:30" in button_data(turn)

    turn = engine.handle_callback(CLIENT_ID, "time:10:00")
    assert "Как к вам обращаться" in texts(turn)

    turn = engine.handle_text(CLIENT_ID, "Анна Петрова")
    assert "Спасибо, Анна Петрова" in texts(turn)
    assert "Теперь оставьте телефон" in texts(turn)
    assert engine.storage.list_all() == []

    turn = engine.handle_text(CLIENT_ID, PASSWORD_LIKE)
    text = texts(turn)
    assert "Проверьте заявку" in text
    assert "Диагностика" in text
    assert "пн, 16.03, 10:00" in text
    assert "Имя: Анна Петрова" in text
    assert "Телефон: +79131234567" in text
    assert "confirm" in button_data(turn)
    assert engine.storage.list_all() == []
    assert turn.notifications == []

    turn = engine.handle_callback(CLIENT_ID, "confirm")
    assert "Заявка №1 создана." in texts(turn)
    assert "Мастер подтвердит запись" in texts(turn)
    assert not notification_texts(turn, CLIENT_ID)
    saved = engine.storage.get(1)
    assert isinstance(saved, Booking)
    assert (saved.user_id, saved.service_id, saved.date, saved.time) == (
        CLIENT_ID, "diagnostics", DAY, "10:00",
    )
    assert saved.duration_min == 30
    assert (saved.name, saved.phone, saved.status) == ("Анна Петрова", PHONE, "new")
    assert len(turn.notifications) == 1
    note = turn.notifications[0]
    assert note.user_id == ADMIN_ID
    assert "Новая заявка №1" in note.message.text
    assert "Диагностика, пн, 16.03, 10:00" in note.message.text
    assert "Анна Петрова" in note.message.text and PHONE in note.message.text
    admin_buttons = [button.data for row in note.message.buttons for button in row]
    assert "adm:confirm:1" in admin_buttons and "adm:cancel:1" in admin_buttons

    # Повторное нажатие confirm после создания заявки
    turn = engine.handle_callback(CLIENT_ID, "confirm")
    assert "устарел" in texts(turn)
    assert len(engine.storage.list_all()) == 1


def test_name_and_phone_validation() -> None:
    engine = make_engine()
    choose_time(engine)
    turn = engine.handle_text(CLIENT_ID, "1")
    assert "Напишите имя от 2 до 60" in texts(turn)
    long_name = "А" * 61
    assert "Напишите имя" in texts(engine.handle_text(CLIENT_ID, long_name))
    assert engine.storage.list_all() == []

    turn = engine.handle_text(CLIENT_ID, "Анна-Мария")
    assert "Теперь оставьте телефон" in texts(turn)
    for bad in ("12345", "abc", "1234567890123456"):
        turn = engine.handle_text(CLIENT_ID, bad)
        assert "Не получается разобрать номер" in texts(turn)
        assert engine.storage.list_all() == []

    turn = engine.handle_text(CLIENT_ID, "9131234567")
    assert "Телефон: +79131234567" in texts(turn)
    assert "confirm" in button_data(turn)
    assert engine.storage.list_all() == []


def test_text_in_confirm_step_gets_hint_not_new_booking() -> None:
    engine = make_engine()
    reach_confirm(engine)
    turn = engine.handle_text(CLIENT_ID, "Анна")
    assert "Нажмите «Подтвердить запись»" in texts(turn)
    assert engine.storage.list_all() == []


def test_admin_confirms_and_clients_receive_notification() -> None:
    engine = make_engine()
    confirm_booking(engine)
    turn = engine.handle_callback(ADMIN_ID, "adm:confirm:1")
    assert "подтверждена" in texts(turn)
    assert engine.storage.get(1).status == "confirmed"
    letters = notification_texts(turn, CLIENT_ID)
    assert "Мастер подтвердил вашу запись №1." in letters
    assert "Диагностика" in letters and "пн, 16.03, 10:00" in letters
    assert "Ждём вас." in letters
    client_note = [n for n in turn.notifications if n.user_id == CLIENT_ID][0]
    assert "my" in [button.data for row in client_note.message.buttons for button in row]

    turn = engine.handle_callback(ADMIN_ID, "adm:confirm:1")
    assert "уже подтверждена" in texts(turn)
    assert notification_texts(turn, CLIENT_ID) == ""
    assert engine.storage.get(1).status == "confirmed"


def test_admin_cancel_notifies_client_and_frees_slot() -> None:
    engine = make_engine()
    confirm_booking(engine)
    turn = engine.handle_callback(ADMIN_ID, "adm:cancel:1")
    assert "отменена" in texts(turn)
    assert engine.storage.get(1).status == "cancelled"
    letters = notification_texts(turn, CLIENT_ID)
    assert "Мастер отменил запись №1" in letters
    assert "Диагностика" in letters and "пн, 16.03, 10:00" in letters

    turn = engine.handle_callback(ADMIN_ID, "adm:confirm:1")
    assert "уже отменена" in texts(turn)
    assert engine.storage.get(1).status == "cancelled"
    assert notification_texts(turn, CLIENT_ID) == ""

    # После отмены окно снова доступно другому клиенту
    confirm_booking(engine, user_id=2, name="Борис", phone="+79130000002")
    assert engine.storage.get(2).status == "new"
    assert engine.storage.get(2).time == "10:00"


def test_client_cancels_own_booking_and_admin_is_notified() -> None:
    engine = make_engine()
    confirm_booking(engine)
    turn = engine.handle_callback(2, "cancel:1")
    assert "Запись не найдена." in texts(turn)
    assert engine.storage.get(1).status == "new"
    assert turn.notifications == []

    turn = engine.handle_callback(CLIENT_ID, "cancel:1")
    assert "Запись №1 отменена." in texts(turn)
    assert engine.storage.get(1).status == "cancelled"
    assert "Клиент отменил запись №1" in notification_texts(turn, ADMIN_ID)
    admin_note = [n for n in turn.notifications if n.user_id == ADMIN_ID][0]
    assert "adm:list" in [b.data for row in admin_note.message.buttons for b in row]

    turn = engine.handle_callback(CLIENT_ID, "cancel:1")
    assert "уже отменена" in texts(turn)
    assert notification_texts(turn, ADMIN_ID) == ""


def test_cancelled_booking_is_not_shown_in_my() -> None:
    engine = make_engine()
    confirm_booking(engine)
    turn = engine.handle_callback(CLIENT_ID, "my")
    text = texts(turn)
    assert "Ваши активные записи" in text
    assert "№1" in text and "новая" in text
    assert "cancel:1" in button_data(turn)

    engine.handle_callback(ADMIN_ID, "adm:confirm:1")
    assert "подтверждена" in texts(engine.handle_callback(CLIENT_ID, "my"))

    engine.handle_callback(CLIENT_ID, "cancel:1")
    turn = engine.handle_callback(CLIENT_ID, "my")
    assert "У вас пока нет активных записей." in texts(turn)
    assert "cancel:1" not in button_data(turn)


def test_slot_taken_before_time_button_click() -> None:
    engine = make_engine()
    choose_service(engine, user_id=2)
    make_booking(engine.storage, user_id=CLIENT_ID, time="10:00", duration_min=30)
    turn = engine.handle_callback(2, "time:10:00")
    text = texts(turn)
    assert "Это время уже недоступно" in text
    assert "Как к вам обращаться" not in text
    data = button_data(turn)
    assert "time:10:00" not in data and "time:10:30" in data
    turn = engine.handle_text(2, "Анна")
    assert "Выберите вариант на кнопках" in texts(turn)
    assert len(engine.storage.list_all()) == 1


def test_conflict_at_confirm_returns_to_time_choice() -> None:
    engine = make_engine()
    reach_confirm(engine, user_id=CLIENT_ID, name="Первый", phone="+79130000001")
    reach_confirm(engine, user_id=2, name="Второй", phone="+79130000002")

    turn = engine.handle_callback(CLIENT_ID, "confirm")
    assert "Заявка №1 создана." in texts(turn)

    turn = engine.handle_callback(2, "confirm")
    text = texts(turn)
    assert "Это время только что заняли" in text
    assert "time:10:30" in button_data(turn)
    assert turn.notifications == []
    assert len(engine.storage.list_all()) == 1
    assert engine.storage.get(1).user_id == CLIENT_ID

    turn = engine.handle_callback(2, "time:10:30")
    assert "10:30" in texts(turn) and "Как к вам обращаться" in texts(turn)
    engine.handle_text(2, "Второй")
    engine.handle_text(2, "+79130000002")
    turn = engine.handle_callback(2, "confirm")
    assert "Заявка №2 создана." in texts(turn)
    assert engine.storage.get(2).time == "10:30"
    assert notification_texts(turn, ADMIN_ID).startswith("Новая заявка №2")


def test_stale_callbacks_without_dialog() -> None:
    engine = make_engine()
    for data in ("date:2026-03-16", "time:10:00", "back:dates", "back:time"):
        turn = engine.handle_callback(CLIENT_ID, data)
        assert "Кнопка уже неактуальна" in texts(turn)
    turn = engine.handle_callback(CLIENT_ID, "confirm")
    assert "устарел" in texts(turn)
    assert engine.storage.list_all() == []


def test_invalid_date_and_time_return_to_choice() -> None:
    engine = make_engine()
    start_dialog(engine)
    engine.handle_callback(CLIENT_ID, "svc:diagnostics")
    turn = engine.handle_callback(CLIENT_ID, "date:2026-03-22")  # воскресенье
    assert "Этот день уже недоступен" in texts(turn)
    data = button_data(turn)
    assert "date:2026-03-16" in data and "date:2026-03-22" not in data
    turn = engine.handle_callback(CLIENT_ID, "time:10:00")
    assert "Кнопка уже неактуальна" in texts(turn)

    engine.handle_callback(CLIENT_ID, "date:2026-03-16")
    turn = engine.handle_callback(CLIENT_ID, "time:08:00")
    assert "Это время уже недоступно" in texts(turn)
    assert "time:10:00" in button_data(turn)
    assert "Как к вам обращаться" not in texts(turn)
    assert engine.handle_callback(CLIENT_ID, "time:10:00")
    assert engine.storage.list_all() == []


def test_days_off_are_not_offered_by_engine() -> None:
    friday = datetime(2026, 3, 20, 9, 0, tzinfo=TZ)
    engine = make_engine(now_value=friday)
    start_dialog(engine)
    turn = engine.handle_callback(CLIENT_ID, "svc:diagnostics")
    data = button_data(turn)
    assert "date:2026-03-22" not in data
    assert "date:2026-03-21" in data and "date:2026-03-23" in data


def test_back_keeps_service_and_duration() -> None:
    engine = make_engine()
    start_dialog(engine)
    engine.handle_callback(CLIENT_ID, "svc:cleaning")
    engine.handle_callback(CLIENT_ID, "date:2026-03-16")
    turn = engine.handle_callback(CLIENT_ID, "time:11:00")
    assert "11:00" in texts(turn)
    turn = engine.handle_callback(CLIENT_ID, "back:time")
    assert "Свободное время" in texts(turn)
    data = button_data(turn)
    assert "time:12:00" in data and "time:12:30" not in data
    turn = engine.handle_callback(CLIENT_ID, "back:dates")
    assert "date:2026-03-16" in button_data(turn)
    engine.handle_callback(CLIENT_ID, "date:2026-03-16")
    engine.handle_callback(CLIENT_ID, "time:12:00")
    engine.handle_text(CLIENT_ID, "Анна")
    engine.handle_text(CLIENT_ID, PHONE)
    turn = engine.handle_callback(CLIENT_ID, "confirm")
    assert "Заявка №1 создана." in texts(turn)
    saved = engine.storage.get(1)
    assert saved.service_id == "cleaning" and saved.duration_min == 60 and saved.time == "12:00"


def test_my_bookings_empty_and_cancel_draft() -> None:
    engine = make_engine()
    turn = engine.handle_callback(CLIENT_ID, "my")
    assert "У вас пока нет активных записей." in texts(turn)
    assert "start" in button_data(turn)

    start_dialog(engine)
    choose_service(engine)
    engine.handle_callback(CLIENT_ID, "time:10:00")
    turn = engine.handle_text(CLIENT_ID, "/cancel")
    assert "Черновик записи удалён." in texts(turn)
    turn = engine.handle_text(CLIENT_ID, "Анна")
    assert "Я не понял сообщение" in texts(turn)
    assert "Сейчас нечего отменять" in texts(engine.handle_text(CLIENT_ID, "/cancel"))
    assert engine.storage.list_all() == []


def test_start_resets_draft_and_dialogs_are_per_user() -> None:
    engine = make_engine()
    choose_time(engine)
    engine.handle_text(CLIENT_ID, "Анна")
    turn = engine.handle_text(2, "Борис")
    assert "Я не понял сообщение" in texts(turn)
    turn = engine.handle_text(CLIENT_ID, "/start")
    assert "svc:diagnostics" in button_data(turn)
    assert "Я не понял сообщение" in texts(engine.handle_text(CLIENT_ID, "Анна"))
    assert engine.storage.list_all() == []


def test_forget_deletes_only_this_users_contacts() -> None:
    engine = make_engine()
    confirm_booking(engine, user_id=CLIENT_ID)
    confirm_booking(engine, user_id=2, slot="11:00", name="Борис", phone="+79130000002")
    assert len(engine.storage.list_all()) == 2

    start_dialog(engine, user_id=CLIENT_ID)
    engine.handle_callback(CLIENT_ID, "svc:diagnostics")
    engine.handle_callback(CLIENT_ID, "date:2026-03-17")
    engine.handle_callback(CLIENT_ID, "time:10:00")

    turn = engine.handle_text(CLIENT_ID, "/forget")
    assert "Удалено записей: 1" in texts(turn)
    assert engine.storage.get(1) is None
    assert engine.storage.get(2) is not None and engine.storage.get(2).name == "Борис"
    assert len(engine.storage.list_all()) == 1
    assert "У вас пока нет активных записей." in texts(engine.handle_text(CLIENT_ID, "/my"))
    assert "Я не понял сообщение" in texts(engine.handle_text(CLIENT_ID, "Анна"))


def test_forget_without_bookings_still_clears_draft() -> None:
    engine = make_engine()
    choose_time(engine)
    turn = engine.handle_text(CLIENT_ID, "/forget")
    assert "Удалено записей: 0" in texts(turn)
    assert "Я не понял сообщение" in texts(engine.handle_text(CLIENT_ID, "Анна"))


def test_admin_guard_for_text_and_callbacks() -> None:
    engine = make_engine()
    assert "только мастеру" in texts(engine.handle_text(CLIENT_ID, "/admin"))
    assert "только мастеру" in texts(engine.handle_callback(CLIENT_ID, "adm:list"))
    assert "только мастеру" in texts(engine.handle_callback(CLIENT_ID, "adm:confirm:1"))
    assert "только мастеру" in texts(engine.handle_callback(CLIENT_ID, "adm:cancel:1"))
    turn = engine.handle_text(ADMIN_ID, "/admin")
    assert "Активных заявок нет." in texts(turn)
    assert "adm:list" in button_data(turn)


def test_admin_overview_shows_statuses_and_actions() -> None:
    engine = make_engine()
    confirm_booking(engine, user_id=CLIENT_ID)
    confirm_booking(engine, user_id=2, slot="11:00", name="Борис", phone="+79130000002")
    engine.handle_callback(ADMIN_ID, "adm:confirm:1")
    turn = engine.handle_callback(ADMIN_ID, "adm:list")
    text = texts(turn)
    assert "Заявки мастерской" in text
    assert "№1" in text and "подтверждена" in text
    assert "№2" in text and "новая" in text
    data = button_data(turn)
    assert "adm:confirm:1" not in data and "adm:cancel:1" in data
    assert "adm:confirm:2" in data and "adm:cancel:2" in data
    assert "adm:list" in data


def test_admin_action_with_missing_booking_or_bad_data() -> None:
    engine = make_engine()
    turn = engine.handle_callback(ADMIN_ID, "adm:confirm:999")
    assert "не найдена" in texts(turn)
    turn = engine.handle_callback(ADMIN_ID, "adm:cancel:999")
    assert "не найдена" in texts(turn)
    turn = engine.handle_callback(ADMIN_ID, "adm:ban:1")
    assert "Неизвестное действие мастера." in texts(turn)
    turn = engine.handle_callback(ADMIN_ID, "adm:confirm:abc")
    assert "Неизвестное действие мастера." in texts(turn)


def test_help_unknown_command_and_unknown_callback() -> None:
    engine = make_engine()
    text = texts(engine.handle_text(CLIENT_ID, "/help"))
    assert "/my" in text and "/forget" in text and "/cancel" in text
    assert "Неизвестная команда" in texts(engine.handle_text(CLIENT_ID, "/whatever"))
    assert "Кнопка уже неактуальна" in texts(engine.handle_callback(CLIENT_ID, "zzz"))
    assert "Услуга не найдена" in texts(engine.handle_callback(CLIENT_ID, "svc:nope"))
    assert "Кнопка уже неактуальна" in texts(engine.handle_callback(CLIENT_ID, "back:weird"))

    start_dialog(engine)
    engine.handle_callback(CLIENT_ID, "svc:diagnostics")
    turn = engine.handle_callback(CLIENT_ID, "date:2026-03-16")
    assert "time:10:00" in button_data(turn)
    turn = engine.handle_callback(CLIENT_ID, "back:services")
    assert "svc:diagnostics" in button_data(turn)


def test_start_without_admin_does_not_notify_anyone() -> None:
    engine = make_engine(admin_ids=())
    turn = confirm_booking(engine)
    assert turn.notifications == []
    assert "только мастеру" in texts(engine.handle_text(CLIENT_ID, "/admin"))
