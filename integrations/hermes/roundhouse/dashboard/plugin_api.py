"""What the page asks for, at /api/plugins/roundhouse/. Hermes checks who asks; RoundHouse's key stays in this process.

Every answer is 200 with ``ok``: a problem is a sentence for the person, not a failed request.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

from fastapi import APIRouter, Body

# Hermes loads this file alone, so the client beside the plugin is loaded by its place.
_spec = importlib.util.spec_from_file_location("roundhouse_dashboard_client", Path(__file__).parent.parent / "client.py")
client = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(client)

router = APIRouter()


def _provider_installed() -> bool:
    """Whether Hermes can chat through RoundHouse, which the second package adds."""
    try:
        from providers import get_provider_profile

        return get_provider_profile("roundhouse") is not None
    except Exception:
        return False


def _answer(work) -> dict:
    try:
        return {"ok": True, **work()}
    except client.Problem as problem:
        return {"ok": False, "off": problem.off, "error": str(problem)}


@router.get("/summary")
def summary() -> dict:
    return _answer(lambda: {**client.summary(), "provider": _provider_installed()})


@router.post("/start")
def start(body: dict = Body(default={})) -> dict:
    asked = {"model": str(body.get("model") or ""), "waitMs": 0}
    return _answer(lambda: client.api("tools/start", asked, timeout=60))


@router.post("/stop")
def stop(body: dict = Body(default={})) -> dict:
    return _answer(lambda: client.api("tools/stop", {"id": str(body.get("id") or "")}, timeout=60))
