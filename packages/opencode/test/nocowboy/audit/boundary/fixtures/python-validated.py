from fastapi import FastAPI
from pydantic import BaseModel


class Address(BaseModel):
    city: str


class User(BaseModel):
    name: str
    address: Address


app = FastAPI()


@app.post("/users")
async def create_user(payload: User):
    return payload
