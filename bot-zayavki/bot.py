"""Запуск Telegram-бота: python bot.py

Перед запуском скопируйте .env.example в .env и заполните BOT_TOKEN и ADMIN_IDS.
"""

from __future__ import annotations

import logging
import sys

from zayavka.config import load_settings
from zayavka.engine import Engine
from zayavka.storage import SQLiteStorage
from zayavka.telegram_bot import build_application


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    try:
        settings = load_settings()
    except ValueError as exc:
        print(f"Ошибка настроек: {exc}")
        return 2
    if not settings.bot_token:
        print("BOT_TOKEN не задан. Скопируйте .env.example в .env и вставьте токен от @BotFather.")
        print("Без токена доступна веб-песочница: python -m zayavka.demo")
        return 2
    if not settings.admin_ids:
        print("ADMIN_IDS пуст: заявки будут создаваться, но мастер не получит уведомлений и /admin.")
    storage = SQLiteStorage(settings.db_path)
    engine = Engine(
        storage,
        admin_ids=settings.admin_ids,
        workshop=settings.workshop,
        timezone=settings.timezone,
    )
    application = build_application(engine, settings)
    print(f"Бот запущен. Мастерская: {settings.workshop}. Часовой пояс: {settings.timezone}.")
    print("Остановка: Ctrl+C. Для веб-песочницы без токена: python -m zayavka.demo")
    try:
        application.run_polling(allowed_updates=["message", "callback_query"])
    finally:
        storage.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
