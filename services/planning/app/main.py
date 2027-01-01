import hmac
import json
import logging
import time
from contextlib import asynccontextmanager
from datetime import datetime
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from . import analytics, mrp, planner
from .config import settings

logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("planning")


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.pool = AsyncConnectionPool(
        settings.database_url,
        min_size=1,
        max_size=5,
        open=False,
        timeout=5,
        check=AsyncConnectionPool.check_connection,
        kwargs={"row_factory": dict_row, "options": f"-c search_path={settings.db_schema}"},
    )
    await app.state.pool.open()
    yield
    await app.state.pool.close()


app = FastAPI(title="SupplySphere planning service", version="1.0.0", lifespan=lifespan)


def require_key(x_service_key: str = Header(default="")):
    if not hmac.compare_digest(x_service_key.encode(), settings.service_key.encode()):
        raise HTTPException(401, "Service key is missing or wrong")


async def db(request: Request):
    async with request.app.state.pool.connection() as conn:
        yield conn


private = [Depends(require_key)]


@app.middleware("http")
async def access_log(request: Request, call_next):
    started = time.perf_counter()
    response = await call_next(request)
    log.info(
        json.dumps(
            {
                "service": "planning",
                "requestId": request.headers.get("x-request-id"),
                "path": request.url.path,
                "status": response.status_code,
                "ms": round((time.perf_counter() - started) * 1000),
            }
        )
    )
    return response


@app.exception_handler(ValueError)
async def bad_value(_: Request, err: ValueError):
    return JSONResponse({"detail": str(err)}, status_code=422)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
async def ready(conn=Depends(db)):
    await conn.execute("SELECT 1")
    return {"status": "ready"}


def today():
    return datetime.now(ZoneInfo("Asia/Kolkata")).date()


@app.get("/plan", dependencies=private)
async def advice(warehouse_id: UUID, conn=Depends(db)) -> list[mrp.Advice]:
    return await planner.advice(conn, str(warehouse_id), today())


@app.get("/outlook", dependencies=private)
async def outlook(warehouse_id: UUID, conn=Depends(db)) -> dict:
    return await planner.outlook(conn, str(warehouse_id), today())


@app.get("/analytics", dependencies=private)
async def report(days: int = Query(90, ge=1, le=365), warehouse_id: UUID | None = None, conn=Depends(db)) -> dict:
    return await analytics.report(conn, days, str(warehouse_id) if warehouse_id else None)
