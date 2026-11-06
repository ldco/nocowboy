from typing import Dict, List, Optional, Sequence

from fastapi import FastAPI

app = FastAPI()


@app.get("/typed")
async def typed(
    items: list[int],
    names: List[str],
    filters: Dict[str, str],
    mapping: dict[str, str],
    maybe: Optional[list[str]],
    seq: Sequence[int],
    pair: tuple[int, str],
    ids: set[int],
):
    return items
