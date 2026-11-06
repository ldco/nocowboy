from typing import Any, Dict, Optional, Union

from fastapi import FastAPI

app = FastAPI()


@app.get("/bare-dict")
async def bare_dict(payload: Dict):
    return payload


@app.get("/dict-any")
async def dict_any(payload: Dict[str, Any]):
    return payload


@app.get("/optional-dict")
async def optional_dict(payload: Optional[dict]):
    return payload


@app.get("/union-dict")
async def union_dict(payload: Union[dict, str]):
    return payload


@app.get("/list-dict")
async def list_dict(payload: list[dict]):
    return payload
