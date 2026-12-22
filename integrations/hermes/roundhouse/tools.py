"""The assistant's tools. Each answers with JSON; a problem is one plain sentence under "error", never an exception."""

from __future__ import annotations

import http.client
import json
import re
from urllib.parse import quote

from . import client

START_WAIT = 50  # seconds a start is watched before the tool answers "still loading"
ASK_WAIT = 100
ASK_TOKENS, ASK_TOKENS_MOST = 2048, 16384

_THINKING = re.compile(r"^\s*<think>.*?(</think>|$)", re.S)


def _clean(value) -> str:
    return str(value or "").strip()


def _live(run: dict) -> bool:
    return run.get("state") in ("starting", "ready")


def _which(runs: list[dict], wanted: str) -> list[dict]:
    """The runs meant by an id, a name or, when nothing is called exactly that, a part of a name."""
    low = wanted.lower()
    same = [r for r in runs if low in {_clean(r.get(k)).lower() for k in ("id", "model", "name", "modelId")}]
    return same or [r for r in runs if low in _clean(r.get("model")).lower() or low in _clean(r.get("name")).lower()]


def status() -> dict:
    seen = client.summary()
    return {"app": seen["app"], "memory": seen["memory"], "running": seen["running"]}


def models(search: str = "") -> dict:
    found = [m for m in client.summary()["models"] if search.lower() in _clean(m.get("name")).lower()]
    return {"models": found[:60], "total": len(found)}


def start(model: str, engine: str = "", wait: float = START_WAIT) -> dict:
    """``{"running": …}``, whatever its state is by then."""
    if not model:
        raise client.Problem("Say which model to start, by its name.")
    body = {"model": model, "waitMs": int(wait * 1000), **({"engine": engine} if engine else {})}
    return client.api("tools/start", body, timeout=wait + 30)


def start_tool(model: str, engine: str = "") -> dict:
    run = start(model, engine).get("running") or {}
    if run.get("state") in ("failed", "stopped"):
        raise client.Problem(f"{run.get('model')} did not start on {run.get('engine')}. {_clean(run.get('why'))} roundhouse_why shows more.")
    if run.get("state") == "starting":
        return {"running": run, "note": "It is still loading. Large models take minutes: ask roundhouse_status again soon."}
    return {"running": run}


def stop(wanted: str) -> dict:
    if not wanted:
        raise client.Problem("Say which model to stop, by its name.")
    on = [r for r in client.summary()["running"] if _live(r)]
    hit = _which(on, wanted)
    if not on:
        raise client.Problem("No model is running, so there is nothing to stop.")
    if not hit:
        raise client.Problem(f'"{wanted}" is not running. Running now: {", ".join(_clean(r.get("model")) for r in on)}.')
    if len(hit) > 1:
        ids = ", ".join(f"{r.get('id')} ({r.get('model')} on {r.get('engine')})" for r in hit)
        raise client.Problem(f'More than one running model matches "{wanted}". Give the id: {ids}.')
    client.api("tools/stop", {"id": hit[0]["id"]}, timeout=60)
    return {"stopped": {"id": hit[0]["id"], "model": hit[0].get("model")}}


def why(wanted: str = "") -> dict:
    runs = client.summary()["running"]
    hit = _which(runs, wanted) if wanted else runs
    run = next((r for r in hit if r.get("state") == "failed"), None)
    if not run and wanted and hit:
        raise client.Problem(f"{hit[0].get('model')} did not fail: it is {hit[0].get('state')}.")
    if not run:
        who = f'"{wanted}" has not' if wanted else "No model has"
        raise client.Problem(f"{who} failed in the last few minutes. For older runs open History in RoundHouse.")
    try:
        more = client.api(f"explain/run/{quote(_clean(run.get('id')), safe='')}")
    except client.Problem:
        more = {}
    ended = more.get("exit") or {}
    return {
        "model": run.get("model"),
        "engine": run.get("engine"),
        "reason": run.get("why") or ended.get("reason") or ended.get("words") or "The engine gave no reason.",
        "log": [t.get("text") for t in (more.get("trouble") or [])[:6]],
        "changed": [d.get("text") for d in (more.get("diffs") or [])[:6]],
    }


def _to_ask(wanted: str) -> dict:
    seen = client.summary()
    on = [r for r in seen["running"] if _live(r)]
    if wanted:
        hit = _which(on, wanted)
        others = ", ".join(_clean(r.get("model")) for r in on)
        lost = f'"{wanted}" is not running. Start it with roundhouse_start first' + (f", or ask one that runs: {others}." if others else ".")
    else:
        chat = {m.get("id") for m in seen["models"] if m.get("kind") == "chat"}
        hit = [r for r in on if r.get("modelId") in chat]
        lost = "No chat model is running. Choose one from roundhouse_models and start it with roundhouse_start first."
    if not hit:
        raise client.Problem(lost)
    run = next((r for r in hit if r.get("state") == "ready"), None)
    if not run:
        raise client.Problem(f"{hit[0].get('model')} is still loading. Ask again when roundhouse_status says it is ready.")
    return run


def ask(prompt: str, model: str = "", system: str = "", max_tokens=None) -> dict:
    if not prompt:
        raise client.Problem("Say what to ask the model.")
    run = _to_ask(model)
    most = max_tokens if type(max_tokens) is int and max_tokens > 0 else ASK_TOKENS
    most = min(most, ASK_TOKENS_MOST)
    messages = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": prompt}]
    text, ended, cut = "", "", ""
    try:
        for piece in client.chat({"model": run["name"], "messages": messages, "max_tokens": most}, ASK_WAIT):
            if piece.get("error"):
                break
            choice = (piece.get("choices") or [{}])[0]
            text += (choice.get("delta") or {}).get("content") or ""
            ended = choice.get("finish_reason") or ended
    except TimeoutError:
        cut = f"It was stopped after {ASK_WAIT} seconds. Ask for something shorter, or use a faster model."
    except (OSError, http.client.HTTPException):
        pass
    if ended == "length":
        cut = f"It was cut off at {most} tokens. Ask with a larger max_tokens for the rest."
    elif not ended and not cut:
        cut = "It is not complete: the engine stopped partway."
    text = _THINKING.sub("", text).strip()
    if not text:
        raise client.Problem(f"{run.get('model')} gave no answer. {cut or 'Ask in other words.'}")
    note = "From a model running on this computer. Check it before relying on it."
    return {"answer": text, "model": run.get("model"), "engine": run.get("engine"), "note": note, **({"cut": cut} if cut else {})}


def _tool(work):
    def handler(args: dict | None = None, **_context) -> str:
        try:
            return json.dumps(work(args if isinstance(args, dict) else {}), ensure_ascii=False)
        except client.Problem as problem:
            return json.dumps({"error": str(problem)}, ensure_ascii=False)
        except Exception as error:  # a tool never raises into the conversation
            return json.dumps({"error": f"The RoundHouse plugin met a problem of its own ({type(error).__name__})."})

    return handler


def _schema(name: str, description: str, required=(), **properties) -> dict:
    return {
        "name": name,
        "description": description,
        "parameters": {"type": "object", "properties": properties, "required": list(required)},
    }


def _text(description: str) -> dict:
    return {"type": "string", "description": description}


_SPECS = [
    (
        _schema("roundhouse_status", "What RoundHouse runs on this computer now: models, engine, speed, context, and how full the memory is."),
        lambda a: status(),
    ),
    (
        _schema("roundhouse_models", "The models on this computer that RoundHouse can start, how each fits in memory and its last speed.", search=_text("Part of a name.")),
        lambda a: models(_clean(a.get("search"))),
    ),
    (
        _schema(
            "roundhouse_start",
            "Start a local model in RoundHouse with its usual settings. Loading can take minutes and fills memory, so start one only when the person asked for it or agreed.",
            ["model"],
            model=_text("Name or id from roundhouse_models."),
            engine=_text("Engine id. Leave out to let RoundHouse choose."),
        ),
        lambda a: start_tool(_clean(a.get("model")), _clean(a.get("engine"))),
    ),
    (
        _schema(
            "roundhouse_stop",
            "Stop a running local model and free its memory. Other apps may be using it: stop one only when the person asked.",
            ["model"],
            model=_text("Name or running id from roundhouse_status."),
        ),
        lambda a: stop(_clean(a.get("model"))),
    ),
    (
        _schema(
            "roundhouse_ask",
            "Send one prompt to a model running on this computer and get its answer. For small jobs: summaries, drafts, simple rewrites. It sees only the prompt, no files. When to use it: skill roundhouse:local-models.",
            ["prompt"],
            prompt=_text("Everything the model needs to know."),
            model=_text("A running model. Leave out for the one that runs."),
            system=_text("Instructions for the model."),
            max_tokens={"type": "integer", "description": f"Longest answer, {ASK_TOKENS} tokens unless set."},
        ),
        lambda a: ask(_clean(a.get("prompt")), _clean(a.get("model")), _clean(a.get("system")), a.get("max_tokens")),
    ),
    (
        _schema(
            "roundhouse_why",
            "Why a local model failed to start, in plain words.",
            model=_text("Name of the model. Leave out for the latest failure."),
        ),
        lambda a: why(_clean(a.get("model"))),
    ),
]

TOOLS = {schema["name"]: (schema, _tool(work)) for schema, work in _SPECS}
