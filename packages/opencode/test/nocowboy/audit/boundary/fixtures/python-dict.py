from fastapi import FastAPI

app = FastAPI()


@app.post("/users")
async def create_user(payload: dict):
    return payload
