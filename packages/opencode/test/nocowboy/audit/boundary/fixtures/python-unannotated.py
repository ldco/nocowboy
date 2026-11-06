from fastapi import FastAPI

app = FastAPI()


@app.get("/search")
async def search(q):
    return q
