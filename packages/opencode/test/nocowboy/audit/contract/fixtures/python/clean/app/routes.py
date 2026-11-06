from fastapi import APIRouter

router = APIRouter()


@router.post("/items")
def create_item(item: Item):
    return item


@router.get("/items")
def list_items():
    return []
