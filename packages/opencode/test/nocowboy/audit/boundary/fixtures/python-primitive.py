from fastapi import FastAPI

app = FastAPI()


@app.get("/users")
async def list_users(limit: int):
    return limit
