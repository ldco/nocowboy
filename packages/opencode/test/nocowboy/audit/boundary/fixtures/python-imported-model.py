from fastapi import FastAPI

from .schemas import UserCreate

app = FastAPI()


@app.post("/users")
async def create_user(payload: UserCreate):
    return payload
