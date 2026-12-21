from __future__ import annotations

import io
import os
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, model_validator

from .exporters import build_csv, build_workbook
from .models import CATEGORIES, CatalogResult
from .scraper import ScrapeError
from .service import collect_books
from .validation import DEMO_MAX_PAGES, ValidationError, validate_params

STATIC_DIR = Path(__file__).resolve().parent / "static"
CACHE_TTL = 300
DEFAULT_PORT = 8010


class CatalogRequest(BaseModel):
    category: str
    pages: int = 5
    max_price: float | None = None
    min_rating: int = 0

    @model_validator(mode="before")
    @classmethod
    def reject_boolean_numbers(cls, data: object) -> object:
        if isinstance(data, dict):
            for field in ("pages", "max_price", "min_rating"):
                if isinstance(data.get(field), bool):
                    raise ValueError("Boolean values are not allowed")
        return data


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        self.status = status
        self.code = code
        self.message = message


class TTLCache:
    """Результаты сбора в памяти процесса, без записи на диск."""

    def __init__(self, ttl: float = CACHE_TTL, clock: Callable[[], float] = time.monotonic) -> None:
        self.ttl = ttl
        self.clock = clock
        self._items: dict[tuple, tuple[float, CatalogResult]] = {}
        self._lock = threading.Lock()

    def get(self, key: tuple) -> CatalogResult | None:
        with self._lock:
            item = self._items.get(key)
            if item is None:
                return None
            expires, value = item
            if self.clock() >= expires:
                del self._items[key]
                return None
            return value

    def set(self, key: tuple, value: CatalogResult) -> None:
        with self._lock:
            self._items[key] = (self.clock() + self.ttl, value)

    def clear(self) -> None:
        with self._lock:
            self._items.clear()


def _validate_web(category: object, pages: object, max_price: object, min_rating: object) -> tuple:
    try:
        return validate_params(
            category, pages, max_price, min_rating, max_pages=DEMO_MAX_PAGES
        )
    except ValidationError as exc:
        raise ApiError(422, "validation_error", str(exc)) from exc


def create_app(
    *, ttl: float = CACHE_TTL, clock: Callable[[], float] = time.monotonic
) -> FastAPI:
    app = FastAPI(title="Полка", docs_url=None, redoc_url=None)
    cache = TTLCache(ttl=ttl, clock=clock)
    app.state.cache = cache
    app.state.fetch = collect_books

    def get_catalog(params: tuple) -> tuple[CatalogResult, bool]:
        cached = cache.get(params)
        if cached is not None:
            return cached, True
        try:
            result = app.state.fetch(*params)
        except ScrapeError as exc:
            raise ApiError(502, "source_unavailable", str(exc)) from exc
        cache.set(params, result)
        return result, False

    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
        return JSONResponse(
            {"error": {"code": exc.code, "message": exc.message}},
            status_code=exc.status,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        message = (
            "Проверьте поля запроса. Страницы: целое число от 1 до 5. "
            "Рейтинг: целое число от 0 до 5. Цена: число не меньше 0. "
            "Категория должна быть из списка."
        )
        return JSONResponse(
            {"error": {"code": "validation_error", "message": message}},
            status_code=422,
        )

    @app.exception_handler(Exception)
    async def handle_unexpected(request: Request, exc: Exception) -> JSONResponse:
        return JSONResponse(
            {
                "error": {
                    "code": "internal_error",
                    "message": "Внутренняя ошибка демо. Повторите запрос.",
                }
            },
            status_code=500,
        )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' https://books.toscrape.com data:; "
            "style-src 'self'; script-src 'self'; connect-src 'self'; "
            "font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
        )
        return response

    @app.get("/", include_in_schema=False)
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    @app.get("/legal/privacy", include_in_schema=False)
    def privacy() -> FileResponse:
        return FileResponse(STATIC_DIR / "legal" / "privacy.html")

    @app.get("/legal/offer", include_in_schema=False)
    def offer() -> FileResponse:
        return FileResponse(STATIC_DIR / "legal" / "offer.html")

    @app.get("/api/docs", include_in_schema=False)
    def api_docs() -> FileResponse:
        return FileResponse(STATIC_DIR / "docs.html")

    @app.get("/health")
    def health() -> dict:
        return {"status": "ok", "service": "polka"}

    @app.get("/api/categories")
    def categories() -> dict:
        return {
            "categories": [
                {"slug": c.slug, "title": c.title} for c in CATEGORIES.values()
            ],
            "max_pages": DEMO_MAX_PAGES,
            "source": "books.toscrape.com",
        }

    @app.post("/api/books")
    def books(payload: CatalogRequest) -> dict:
        params = _validate_web(
            payload.category, payload.pages, payload.max_price, payload.min_rating
        )
        result, cached = get_catalog(params)
        data = result.as_dict()
        data["summary"]["cached"] = cached
        return data

    def export_response(
        category: str,
        pages: int,
        max_price: float | None,
        min_rating: int,
        fmt: str,
    ) -> Response:
        params = _validate_web(category, pages, max_price, min_rating)
        result, _ = get_catalog(params)
        if fmt == "xlsx":
            buffer = io.BytesIO()
            build_workbook(result).save(buffer)
            content = buffer.getvalue()
            media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            filename = f"polka-{category}.xlsx"
        else:
            content = build_csv(result.books)
            media_type = "text/csv; charset=utf-8"
            filename = f"polka-{category}.csv"
        return Response(
            content=content,
            media_type=media_type,
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Cache-Control": "no-store",
            },
        )

    @app.get("/api/export.xlsx")
    def export_xlsx(
        category: str,
        pages: int = 5,
        max_price: float | None = None,
        min_rating: int = 0,
    ) -> Response:
        return export_response(category, pages, max_price, min_rating, "xlsx")

    @app.get("/api/export.csv")
    def export_csv(
        category: str,
        pages: int = 5,
        max_price: float | None = None,
        min_rating: int = 0,
    ) -> Response:
        return export_response(category, pages, max_price, min_rating, "csv")

    if STATIC_DIR.is_dir():
        app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
    return app


app = create_app()


def _port() -> int:
    raw = os.environ.get("PORT", str(DEFAULT_PORT))
    try:
        port = int(raw)
    except ValueError as exc:
        raise SystemExit("PORT должен быть целым числом от 1 до 65535.") from exc
    if not 1 <= port <= 65535:
        raise SystemExit("PORT должен быть целым числом от 1 до 65535.")
    return port


if __name__ == "__main__":
    port = _port()
    print(f"Полка: http://127.0.0.1:{port}")
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
