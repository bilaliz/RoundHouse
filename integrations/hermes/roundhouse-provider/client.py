"""Talks to the RoundHouse on this computer. Standard library only.

The same file is in both packages, because Hermes installs each one alone.
RoundHouse's key is read when a request needs it, sent only to a RoundHouse that has proved it knows the key, and never
returned, stored or logged.
"""

from __future__ import annotations

import hashlib
import hmac
import http.client
import json
import os
import re
import secrets
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HOST = "127.0.0.1"
DEFAULT_PORT = 7777
NOT_RUNNING = (
    "RoundHouse is not running. Open it from its desktop icon (or run the start file in its folder), then try again."
)
TOO_OLD = "This RoundHouse does not have what the plugin needs yet. Update RoundHouse, then try again."


class Problem(Exception):
    """Something to tell the person: one plain sentence with what to do next. ``off``: nothing is running there."""

    def __init__(self, message: str, off: bool = False):
        super().__init__(message)
        self.off = off


def data_dir() -> Path:
    """RoundHouse's data folder, found the way RoundHouse finds it."""
    named = os.environ.get("ROUNDHOUSE_DATA", "").strip()
    if named:
        return Path(named).expanduser()
    home = Path.home()
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local") / "RoundHouse"
    if sys.platform == "darwin":
        return home / "Library" / "Application Support" / "RoundHouse"
    return Path(os.environ.get("XDG_DATA_HOME") or home / ".local" / "share") / "roundhouse"


def _port(value) -> int | None:
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if 0 < number < 65536 else None


def port() -> int:
    """``ROUNDHOUSE_PORT``, else the port RoundHouse wrote down at its last start, else 7777."""
    named = _port(os.environ.get("ROUNDHOUSE_PORT"))
    if named:
        return named
    try:
        noted = json.loads((data_dir() / "where.json").read_text(encoding="utf-8"))
        return _port(noted.get("port")) or DEFAULT_PORT
    except (OSError, ValueError, AttributeError):
        return DEFAULT_PORT


def address() -> str:
    return f"http://{HOST}:{port()}"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


# No proxy, whatever the environment says, and no redirect: a request meant for this computer stays on it.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)


def _message(raw: bytes) -> str:
    try:
        error = json.loads(raw.decode("utf-8", "replace")).get("error")
    except (ValueError, AttributeError):
        return ""
    if isinstance(error, dict):
        error = error.get("message")
    return error.strip() if isinstance(error, str) else ""


def request(path: str, body: dict | None = None, *, headers: dict | None = None, timeout: float = 10.0) -> dict:
    """One JSON request that needs no key. Raises ``Problem``."""
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(address() + path, data=data, headers={"Accept": "application/json", **(headers or {})})
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with _opener.open(req, timeout=timeout) as answer:
            raw = answer.read()
    except urllib.error.HTTPError as error:
        with error:
            said = _message(error.read())
        raise Problem(said or (TOO_OLD if error.code == 404 else f"RoundHouse answered with error {error.code}.")) from None
    except TimeoutError:
        raise Problem("RoundHouse did not answer in time. Open RoundHouse to see what it is doing.") from None
    except urllib.error.URLError as error:
        if isinstance(error.reason, TimeoutError):
            raise Problem("RoundHouse did not answer in time. Open RoundHouse to see what it is doing.") from None
        raise Problem(NOT_RUNNING, off=True) from None
    except OSError:
        raise Problem("RoundHouse stopped answering partway. Try again.") from None
    try:
        answer = json.loads(raw.decode("utf-8"))
    except ValueError:
        answer = None
    if not isinstance(answer, dict):
        raise Problem(f"Another program answers at {address()}, not RoundHouse. Set ROUNDHOUSE_PORT to RoundHouse's port.")
    return answer


def _proved_key() -> str:
    """The key, once the program on the port has shown that it knows it too."""
    nonce = secrets.token_hex(16)
    ping = request(f"/api/ping?nonce={nonce}", timeout=3.0)
    try:
        key = (data_dir() / "launch.key").read_text(encoding="utf-8").strip()
    except OSError:
        key = ""
    proof = hmac.new(key.encode(), f"roundhouse-ping:{nonce}".encode(), hashlib.sha256).hexdigest()
    if not re.fullmatch("[0-9a-f]{64}", key) or not hmac.compare_digest(proof, str(ping.get("proof") or "")):
        raise Problem(
            f"The program at {address()} is not the RoundHouse of this user. Close it, or set ROUNDHOUSE_PORT and "
            "ROUNDHOUSE_DATA for Hermes as they are set for RoundHouse."
        )
    return key


def api(path: str, body: dict | None = None, *, timeout: float = 10.0) -> dict:
    """One request to RoundHouse's own API (docs/CODING-TOOLS.md in the RoundHouse repository), with the key."""
    return request(f"/api/{path}", body, headers={"X-RoundHouse-Key": _proved_key()}, timeout=timeout)


def chat(body: dict, seconds: float):
    """The pieces of a streamed answer from /v1/chat/completions, as they come. Raises ``TimeoutError`` after ``seconds``."""
    until = time.monotonic() + seconds
    link = http.client.HTTPConnection(HOST, port(), timeout=seconds)  # goes to this computer, never through a proxy
    try:
        try:
            data = json.dumps({**body, "stream": True, "stream_options": {"include_usage": True}})
            link.request("POST", "/v1/chat/completions", data, {"Content-Type": "application/json"})
            sock, answer = link.sock, link.getresponse()
        except TimeoutError:
            raise
        except OSError:
            raise Problem(NOT_RUNNING, off=True) from None
        if answer.status != 200:
            raise Problem(_message(answer.read()) or f"RoundHouse answered with error {answer.status}.")
        while True:
            left = until - time.monotonic()
            if left <= 0:
                raise TimeoutError
            sock.settimeout(left)
            line = answer.readline()
            if not line:
                return
            if line.startswith(b"data:"):
                try:
                    piece = json.loads(line[5:])
                except ValueError:
                    continue
                if isinstance(piece, dict):
                    yield piece
    finally:
        link.close()  # tells the engine to stop working on it


def summary() -> dict:
    """What is running, how full the memory is, and which models are here."""
    answer = api("tools/summary")
    return {
        "app": answer.get("app") or {},
        "memory": answer.get("memory") or {},
        "running": [r for r in answer.get("running") or [] if isinstance(r, dict)],
        "models": [m for m in answer.get("models") or [] if isinstance(m, dict)],
    }
