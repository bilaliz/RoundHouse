"""RoundHouse as a model provider: the models on this computer, in ``hermes model`` and ``/model``.

``base_url`` stays empty on purpose, as in Hermes' own LM Studio provider: a loopback ``base_url`` or host name on the
profile would claim every local address (Ollama, LM Studio, llama.cpp) for RoundHouse. The address is given only when
this provider is the one in use.
"""

from __future__ import annotations

import re
import time
from typing import Any

from providers import register_provider
from providers.base import ProviderProfile

from . import client

NAME = "roundhouse"
KEYLESS = "roundhouse-on-this-computer"  # RoundHouse asks for no key here; Hermes wants a value to send
LEAST = 64_000  # tokens of context Hermes wants for a chat
FRESH = 10.0  # seconds one look at RoundHouse is good for


def _names(item: dict) -> set[str]:
    """What RoundHouse calls a model: as listed, and as it is served while it runs."""
    names = {str(item[k]) for k in ("name", "model") if item.get(k)}
    return {n.lower() for n in names} | {(re.sub(r"[^\w.-]+", "-", n, flags=re.A).strip("-") or "model").lower() for n in names}


class _Look:
    """What RoundHouse says about its models, kept for a few seconds because Hermes asks many times per turn."""

    def __init__(self):
        self.forget()

    def forget(self) -> None:
        self._kept: dict[tuple, tuple[float, Any]] = {}

    def _keep(self, key: tuple, ask) -> Any:
        found = self._kept.get(key)
        if found and time.monotonic() - found[0] < FRESH:
            return found[1]
        try:
            value = ask()
        except client.Problem:
            value = None
        self._kept[key] = (time.monotonic(), value)
        return value

    def summary(self) -> dict:
        return self._keep((client.address(), "summary"), client.summary) or {"running": [], "models": []}

    def running(self, model: str) -> dict | None:
        return next((r for r in self.summary()["running"] if r.get("name") == model and r.get("state") == "ready"), None)

    def abilities(self, model: str) -> dict:
        """RoundHouse's word on a model that is running; {} when it is not, because then nobody knows yet."""
        if not self.running(model):
            return {}
        shown = self._keep(
            (client.address(), "show", model), lambda: client.request("/api/show", {"model": model}, timeout=3.0)
        )
        can = (shown or {}).get("capabilities")
        if not isinstance(can, list):
            return {}
        known = {"supports_tools": "tools" in can, "supports_vision": "vision" in can, "supports_reasoning": "thinking" in can}
        context = self.context(model)
        return {**known, "context_window": context} if context else known

    def context(self, model: str) -> int | None:
        """The context it runs with; before that, the one loading it on demand would give it; else the most it can take."""
        low, summary = model.lower(), self.summary()
        run = next((r for r in summary["running"] if low in _names(r) and r.get("state") in ("ready", "starting")), {})
        item = self.listed(model)
        return next((n for n in (run.get("context"), *map(item.get, ("onDemandContext", "context", "maxContext"))) if type(n) is int and n > 0), None)

    def listed(self, model: str) -> dict:
        return next((m for m in self.summary()["models"] if model.lower() in _names(m)), {})

    def too_small(self, model: str) -> str:
        """Why Hermes would refuse to chat with it, and what to do; "" when it is large enough or not known."""
        context, most = self.context(model), self.listed(model).get("maxContext")
        if not context or context >= LEAST:
            return ""
        if type(most) is int and 0 < most < LEAST:
            return f"{model} can take {most:,} tokens of context at most, and Hermes needs {LEAST:,}. Choose another model."
        again = " Then stop it and start it again." if self.running(model) else ""
        return (
            f"{model} has a context of {context:,} tokens, and Hermes needs {LEAST:,} or more. "
            f"In RoundHouse, open Start settings for it and raise Context length to {LEAST:,} or more.{again}"
        )

    def chat_models(self) -> list[str]:
        """The names RoundHouse answers to now, running ones first, without the ones known not to chat."""
        listed = client.request("/v1/models", timeout=8.0).get("data")
        summary = self.summary()
        kinds = {m.get("id"): m.get("kind") for m in summary["models"]}
        silent = {m.get("name") for m in summary["models"] if m.get("kind") not in (None, "chat")}
        silent |= {r.get("name") for r in summary["running"] if kinds.get(r.get("modelId")) not in (None, "chat")}
        names = [str(m["id"]) for m in listed or [] if isinstance(m, dict) and m.get("id")]
        return [n for n in dict.fromkeys(names) if n not in silent and not n.startswith("workflow/")]


look = _Look()


class _Abilities(dict):
    """Hermes reads abilities by exact model name; RoundHouse's models change, so each read asks ``look``."""

    def get(self, model, default=None):
        return look.abilities(model) or default


class RoundHouseProfile(ProviderProfile):
    def get_hostname(self) -> str:
        return ""  # never the owner of 127.0.0.1

    def resolve_api_key_secret(self):
        return KEYLESS, "no key needed"

    def seed_pool_credentials(self, *, suppressed_sources, explicitly_configured):
        """The row that puts RoundHouse in the pickers without a sign-in."""
        if "local" in suppressed_sources:
            return []
        return [{"source": "local", "access_token": KEYLESS, "base_url": f"{client.address()}/v1", "label": "This computer"}]

    def runtime_base_url(self, *, api_key: str, default: str, env_url: str) -> str:
        return f"{client.address()}/v1"

    def fetch_models(self, *, api_key=None, base_url=None, timeout: float = 8.0):
        try:
            return look.chat_models()
        except client.Problem:
            return None

    def invalidate_catalog_cache(self) -> None:
        look.forget()

    def get_model_context_length(self, model: str) -> int | None:
        return look.context(model)

    def missing_credentials_hint(self) -> str:
        return "RoundHouse needs no key. Start RoundHouse, then choose one of its models with `hermes model`."


def picker_catalog(force_refresh: bool) -> list[str] | None:
    if force_refresh:
        look.forget()
    return PROFILE.fetch_models()


def choose_model(config, current_model: str, args) -> None:
    """RoundHouse's step in ``hermes model``: no key to ask for, only which model."""
    from hermes_cli.model_setup import note_setup_failure, persist_model_selection
    from hermes_cli.setup import prompt_choice

    look.forget()
    try:
        names = look.chat_models()
    except client.Problem as problem:
        print(f"  {problem}")
        note_setup_failure("no_models")
        return
    if not names:
        print("  RoundHouse has no model running. Start one in RoundHouse, or turn on load on demand there.")
        note_setup_failure("no_models")
        return
    small = {n: look.too_small(n) for n in names}
    shown = [f"{n} (context {look.context(n):,}, too small for Hermes)" if small[n] else n for n in names]
    picked = prompt_choice("Which model should Hermes use?", [*shown, "Leave as it is"], len(names))
    if picked < len(names):
        persist_model_selection(names[picked], NAME)
        print(f"  Hermes now answers with {names[picked]}, through RoundHouse.")
        if small[names[picked]]:
            print(f"  Before you chat: {small[names[picked]]}")


PROFILE = RoundHouseProfile(
    name=NAME,
    display_name="RoundHouse",
    description="RoundHouse (models on this computer, no key)",
    auth_type="api_key",
    env_vars=("ROUNDHOUSE_API_KEY",),  # Hermes wants a name here to list a provider; it is never needed
    ambient_credentials=True,  # being installed is no reason to become the default
    model_capabilities=_Abilities(),
    model_setup_flow=choose_model,
    picker_catalog=picker_catalog,
    catalog_credential_files=(str(client.data_dir() / "instances.json"),),  # its date changes with every start and stop
    supports_health_check=False,
)
register_provider(PROFILE)
