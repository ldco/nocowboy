from typing import Annotated

from fastapi import FastAPI

from .schemas import UserCreate

app = FastAPI()


@app.get("/annotated-int")
async def annotated_int(value: Annotated[int, "metadata"]):
    return value


@app.post("/annotated-model")
async def annotated_model(payload: Annotated[UserCreate, "metadata"]):
    return payload


@app.post("/annotated-dict")
async def annotated_dict(payload: Annotated[dict, "metadata"]):
    return payload
