from typing import Literal, Optional

from fastapi import FastAPI

app = FastAPI()


@app.get("/literal")
async def literal(kind: Literal["a", "b"]):
    return kind


@app.post("/forward")
async def forward(payload: "UserCreate"):
    return payload


@app.post("/optional-forward")
async def optional_forward(payload: Optional["UserCreate"]):
    return payload
