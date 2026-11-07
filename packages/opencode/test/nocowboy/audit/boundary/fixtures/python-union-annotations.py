from typing import Any, Dict, Mapping

from fastapi import FastAPI

from .schemas import UserCreate

app = FastAPI()


@app.get("/str-union")
async def str_union(value: str | None):
    return value


@app.get("/list-union")
async def list_union(value: list[int] | None):
    return value


@app.get("/model-union")
async def model_union(value: UserCreate | None):
    return value


@app.get("/dict-union")
async def dict_union(value: Dict | None):
    return value


@app.get("/any-union")
async def any_union(value: Any | None):
    return value


@app.get("/mapping-union")
async def mapping_union(value: Mapping | None):
    return value


@app.get("/builtin-dict-union")
async def builtin_dict_union(value: dict | None):
    return value
