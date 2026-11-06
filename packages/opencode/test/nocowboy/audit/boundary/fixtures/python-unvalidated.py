from fastapi import FastAPI, Request

app = FastAPI()


@app.post("/users")
async def create_user(request: Request):
    body = await request.json()
    return body
