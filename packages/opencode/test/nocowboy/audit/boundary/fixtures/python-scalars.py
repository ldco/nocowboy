from datetime import date, datetime, time
from decimal import Decimal
from uuid import UUID

from fastapi import FastAPI
from pydantic import EmailStr, HttpUrl

app = FastAPI()


@app.get("/scalars")
async def scalars(
    name: str,
    limit: int,
    ratio: float,
    active: bool,
    raw: bytes,
    created: datetime,
    day: date,
    at: time,
    amount: Decimal,
    id: UUID,
    email: EmailStr,
    url: HttpUrl,
):
    return limit
