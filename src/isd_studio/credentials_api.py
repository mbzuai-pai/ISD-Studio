"""The routes of the person's API key. Only the person may call them (the policy's R2),
and no answer holds the key or anything made from it (ADR 0006, section 1)."""

from typing import Any, cast

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, SecretStr

from isd_studio.credentials.calls import Calls, Look
from isd_studio.credentials.store import ITEMS, Status, StoreError, clean

router = APIRouter()


class Key(BaseModel):
    # A field that is not wanted is ignored, not refused: the 422 answer would repeat its
    # name, and a client with the wrong shape may have put the key there.
    model_config = ConfigDict(hide_input_in_errors=True)

    value: SecretStr


def _calls(request: Request) -> Calls:
    return cast(Calls, request.app.state.credentials)


def _state(status: Status) -> dict[str, str]:
    """The record's word for it; the page that shows it words it."""
    named: dict[str, str] = {"state": status.state}
    return named if status.code is None else {**named, "code": status.code}


def _told(look: Look) -> dict[str, Any]:
    items = {}
    for item in ITEMS:
        stored, since = None, None  # not known unless the store said
        if look.stored is not None:
            stored, since = item in look.stored, look.stored.get(item)
        items[item] = {"stored": stored, "since": since and since.isoformat()}
    return {**_state(look.status), "items": items}


def _refused(verb: str, error: StoreError) -> JSONResponse:
    said = _state(error.status)
    if error.unanswered:
        # "did not" would not be true: the person may still answer the system's dialog
        detail = (
            f"The system's credential store has not answered yet, and may still {verb} "
            "the key. Look at its state again."
        )
        said["change"] = "pending"
    else:
        detail = f"The system's credential store did not {verb} the key."
    return JSONResponse(status_code=409, content={"detail": detail, **said})


@router.get("/credentials")
def look(request: Request) -> dict[str, Any]:
    return _told(_calls(request).look())


@router.put("/credentials/anthropic-api-key", response_model=None)
def save(body: Key, request: Request) -> dict[str, Any] | JSONResponse:
    try:
        key = clean(body.value)
    except ValueError as wrong:  # it says what is wrong and holds nothing of the value
        raise HTTPException(422, detail=str(wrong)) from None
    try:
        return _told(_calls(request).save("anthropic-api-key", key))
    except StoreError as error:
        return _refused("save", error)


@router.delete("/credentials/anthropic-api-key", response_model=None)
def remove(request: Request) -> dict[str, Any] | JSONResponse:
    try:
        return _told(_calls(request).remove("anthropic-api-key"))
    except StoreError as error:
        return _refused("remove", error)
