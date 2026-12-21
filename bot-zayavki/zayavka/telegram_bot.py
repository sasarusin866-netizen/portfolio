"""Telegram-адаптер. Вся логика записи живёт в engine.Engine."""

from __future__ import annotations

import logging

from telegram import BotCommand, InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.error import BadRequest
from telegram.ext import Application, CallbackQueryHandler, ContextTypes, MessageHandler, filters

from .config import Settings
from .engine import Button, Engine, Outgoing, Turn

logger = logging.getLogger(__name__)


def build_markup(outgoing: Outgoing) -> InlineKeyboardMarkup | None:
    rows = [
        [InlineKeyboardButton(button.text, callback_data=button.data) for button in row]
        for row in outgoing.buttons
        if row
    ]
    return InlineKeyboardMarkup(rows) if rows else None


async def _send_turn(bot, chat_id: int, turn: Turn) -> None:
    for message in turn.messages:
        await bot.send_message(chat_id=chat_id, text=message.text, reply_markup=build_markup(message))
    for notification in turn.notifications:
        await bot.send_message(
            chat_id=notification.user_id,
            text=notification.message.text,
            reply_markup=build_markup(notification.message),
        )


async def on_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if update.effective_user is None or update.message is None or update.message.text is None:
        return
    engine: Engine = context.application.bot_data["engine"]
    turn = engine.handle_text(update.effective_user.id, update.message.text)
    await _send_turn(context.bot, update.effective_user.id, turn)


async def on_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    query = update.callback_query
    if query is None or update.effective_user is None:
        return
    await query.answer()
    engine: Engine = context.application.bot_data["engine"]
    turn = engine.handle_callback(update.effective_user.id, query.data or "")
    first = turn.messages[0] if turn.messages else None
    if first is not None and query.message is not None:
        try:
            await query.edit_message_text(text=first.text, reply_markup=build_markup(first))
        except BadRequest as exc:
            if "not modified" not in str(exc).lower():
                await context.bot.send_message(
                    chat_id=update.effective_user.id, text=first.text, reply_markup=build_markup(first)
                )
        remaining = turn.messages[1:]
    else:
        remaining = turn.messages
    for message in remaining:
        await context.bot.send_message(
            chat_id=update.effective_user.id, text=message.text, reply_markup=build_markup(message)
        )
    for notification in turn.notifications:
        await context.bot.send_message(
            chat_id=notification.user_id,
            text=notification.message.text,
            reply_markup=build_markup(notification.message),
        )


async def on_error(update: object, context: ContextTypes.DEFAULT_TYPE) -> None:
    # В лог попадает только тип ошибки и стек без токена.
    logger.error("Не удалось обработать обновление", exc_info=context.error)


async def _post_init(application: Application) -> None:
    await application.bot.set_my_commands([
        BotCommand("start", "Новая запись"),
        BotCommand("my", "Мои записи"),
        BotCommand("cancel", "Убрать черновик"),
        BotCommand("help", "Подсказка"),
        BotCommand("forget", "Удалить мои данные"),
        BotCommand("admin", "Журнал мастера"),
    ])


def build_application(engine: Engine, settings: Settings) -> Application:
    application = (
        Application.builder()
        .token(settings.bot_token)
        .post_init(_post_init)
        .build()
    )
    application.bot_data["engine"] = engine
    application.add_handler(MessageHandler(filters.TEXT, on_text))
    application.add_handler(CallbackQueryHandler(on_callback))
    application.add_error_handler(on_error)
    return application
