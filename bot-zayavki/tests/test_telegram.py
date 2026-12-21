from __future__ import annotations

from support import CLIENT_ID, DAY, make_engine
from telegram import InlineKeyboardMarkup
from zayavka.config import Settings
from zayavka.engine import Button, Outgoing
from zayavka.telegram_bot import build_application, build_markup


def test_build_markup_keeps_rows_and_callback_data() -> None:
    outgoing = Outgoing(
        "Проверка",
        [
            [Button("Диагностика", "svc:diagnostics"), Button("11:00", "time:11:00")],
            [],
            [Button("Подтвердить", "confirm")],
        ],
    )
    markup = build_markup(outgoing)
    assert isinstance(markup, InlineKeyboardMarkup)
    rows = markup.inline_keyboard
    assert len(rows) == 2
    assert [button.text for button in rows[0]] == ["Диагностика", "11:00"]
    assert [button.callback_data for button in rows[0]] == ["svc:diagnostics", "time:11:00"]
    assert rows[1][0].callback_data == "confirm"
    assert build_markup(Outgoing("Без кнопок", [])) is None


def test_build_application_uses_engine_and_registers_handlers() -> None:
    engine = make_engine()
    settings = Settings(
        bot_token="123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
        admin_ids=(90,),
        db_path=":memory:",
        timezone="Asia/Novosibirsk",
        workshop="Тестовая мастерская",
    )
    application = build_application(engine, settings)
    assert application.bot_data["engine"] is engine
    assert len(application.handlers[0]) == 2  # текст и inline-кнопки
    assert application.error_handlers


def test_all_generated_callback_data_fits_telegram_limit() -> None:
    engine = make_engine()
    turns = [engine.handle_text(CLIENT_ID, "/start")]
    turns.append(engine.handle_callback(CLIENT_ID, "svc:diagnostics"))
    turns.append(engine.handle_callback(CLIENT_ID, f"date:{DAY}"))
    turns.append(engine.handle_callback(CLIENT_ID, "time:10:00"))
    turns.append(engine.handle_text(CLIENT_ID, "Анна Петрова"))
    turns.append(engine.handle_text(CLIENT_ID, "+7 913 123-45-67"))
    turns.append(engine.handle_callback(CLIENT_ID, "confirm"))
    turns.append(engine.handle_callback(90, "adm:list"))
    turns.append(engine.handle_callback(90, "adm:confirm:1"))
    turns.append(engine.handle_text(CLIENT_ID, "/my"))
    turns.append(engine.handle_text(90, "/admin"))
    data = [
        button.data
        for turn in turns
        for message in list(turn.messages) + [note.message for note in turn.notifications]
        for row in message.buttons
        for button in row
    ]
    assert data
    assert all(0 < len(item.encode("utf-8")) <= 64 for item in data)
    assert "time:10:00" in data and "adm:confirm:1" in data
