from fastapi import FastAPI

from .schemas import OrderCreate

app = FastAPI()


@app.post(
    "/orders",
)
async def create_order(payload: OrderCreate):
    return payload
