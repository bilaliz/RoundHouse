"""/roundhouse: status, models, start and stop, as text for any place Hermes runs in."""

from __future__ import annotations

from . import client, tools

USAGE = "Use /roundhouse, /roundhouse models, /roundhouse start <model> or /roundhouse stop <model>."
FIT = {"fits": "fits", "partly": "fits in part", "no": "too large", "unknown": "fit not known"}
SHOWN = 20
START_WAIT = 8  # the command answers soon; /roundhouse shows how the start went on


def _gb(mb) -> str:
    return f"{mb / 1024:.1f} GB" if isinstance(mb, (int, float)) else "not known"


def _run_line(run: dict) -> str:
    line = f"  {run.get('model')} on {run.get('engine')}: {run.get('state')}"
    if run.get("tps"):
        line += f", {run['tps']} tokens per second"
    if run.get("state") == "failed" and run.get("why"):
        line += f". {run['why']}"
    return line


def _status() -> str:
    seen = tools.status()
    lines = ["Running on this computer:", *map(_run_line, seen["running"])] if seen["running"] else ["No model is running."]
    for name, level in (("Graphics card", seen["memory"].get("gpu")), ("Memory", seen["memory"].get("ram"))):
        if level:
            lines.append(f"{name}: {_gb(level.get('usedMb'))} of {_gb(level.get('totalMb'))} in use")
    lines.append(f"RoundHouse: {seen['app'].get('url') or client.address()}")
    return "\n".join(lines)


def _models() -> str:
    can = [m for m in tools.models()["models"] if m.get("engineId")]
    if not can:
        return "RoundHouse has no model it can start yet. Open Models in RoundHouse to get one."
    lines = [f"  {m.get('name')}, {_gb(m.get('sizeMb'))}, {FIT.get(m.get('fit'), FIT['unknown'])}" for m in can[:SHOWN]]
    if len(can) > SHOWN:
        lines.append(f"  and {len(can) - SHOWN} more, in RoundHouse")
    return "\n".join(["Models RoundHouse can start here:", *lines])


def _start(model: str) -> str:
    run = tools.start(model, wait=START_WAIT).get("running") or {}
    if run.get("state") == "ready":
        return f"{run.get('model')} is ready on {run.get('engine')}."
    if run.get("state") == "starting":
        return f"{run.get('model')} is loading on {run.get('engine')}. /roundhouse shows when it is ready."
    return f"{run.get('model') or model} did not start. {run.get('why') or 'Open RoundHouse to see why.'}"


def run(raw_args: str = "") -> str:
    word, _, rest = (raw_args or "").strip().partition(" ")
    rest = rest.strip()
    try:
        match word.lower():
            case "" | "status":
                return _status()
            case "models":
                return _models()
            case "start":
                return _start(rest)
            case "stop":
                return f"{tools.stop(rest)['stopped']['model']} has stopped."
            case _:
                return USAGE
    except client.Problem as problem:
        return str(problem)
