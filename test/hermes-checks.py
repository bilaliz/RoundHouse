"""Run by test/e2e/hermes.test.js with Hermes' own Python: the RoundHouse packages inside the real Hermes. Prints one JSON line.

Arguments: the folder with Hermes' source, and the test's own folder. Hermes is imported, never started, and before that a
guard is set: no writing outside the test's folder, no other programs, no connection that leaves this computer, and no look
into the person's own Hermes folder beyond the program itself.
"""
import json
import os
import sys

SOURCE, OWN = (os.path.normcase(os.path.realpath(p)) for p in sys.argv[1:3])
PERSON = os.path.dirname(SOURCE)
PROGRAM = [SOURCE, *(os.path.join(PERSON, n) for n in ("installs", "tools"))]
WRITES = {"os.mkdir": 0, "os.remove": 0, "os.rmdir": 0, "os.truncate": 0, "os.chmod": 0, "os.utime": 0, "shutil.rmtree": 0, "os.link": 1, "os.symlink": 1}
refused = []


def inside(path, folder):
    return path == folder or path.startswith(folder + os.sep)


def guard(event, args):
    def no(what):
        frame, ours = sys._getframe(), False
        while frame:
            ours = ours or os.path.normcase(frame.f_code.co_filename).startswith(OWN)
            frame = frame.f_back
        refused.append([event, what, ours])
        raise PermissionError(f"not in a test: {event} {what}")

    def writing(path):
        if isinstance(path, int) or path is None:
            return
        path = os.path.normcase(os.path.realpath(os.fsdecode(path)))
        if not inside(path, OWN) and os.path.basename(path.replace("\\", "/")) not in ("nul", "null"):
            no(path)

    if event == "open" and not isinstance(args[0], int) and args[0] is not None:
        mode, flags = args[1] or "", args[2] or 0
        if any(c in mode for c in "wax+") or flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT):
            writing(args[0])
        else:
            path = os.path.normcase(os.path.realpath(os.fsdecode(args[0])))
            if inside(path, PERSON) and not any(inside(path, p) for p in PROGRAM):
                no(path)
    elif event == "os.rename":
        writing(args[0]), writing(args[1])
    elif event == "sqlite3.connect":
        if args[0] != ":memory:":
            writing(str(args[0]).removeprefix("file:").split("?")[0])
    elif event in WRITES:
        writing(args[WRITES[event]])
    elif event in ("subprocess.Popen", "os.system", "os.startfile", "os.exec", "os.posix_spawn", "os.fork", "os.spawn"):
        no("")
    elif event == "socket.connect" and isinstance(args[1], tuple) and args[1][0] not in ("127.0.0.1", "::1"):
        no(args[1][0])
    elif event == "socket.getaddrinfo" and args[0] not in (None, "", "127.0.0.1", "::1", "localhost", b"127.0.0.1", b"localhost"):
        no(args[0])


sys.addaudithook(guard)
sys.path.insert(0, sys.argv[1])
out = {}

from hermes_cli.plugins import discover_plugins, get_plugin_manager  # noqa: E402

discover_plugins()
from agent.models_dev import get_model_capabilities  # noqa: E402
from hermes_cli.model_switch_providers import list_authenticated_providers  # noqa: E402
from hermes_cli.runtime_provider import resolve_runtime_provider  # noqa: E402
from model_tools import get_tool_definitions  # noqa: E402
from providers import get_provider_profile  # noqa: E402
from tools.registry import registry  # noqa: E402
from tools.skills_tool import skill_view  # noqa: E402
from tools.tool_search import dispatch_tool_search  # noqa: E402

call = lambda name, **args: json.loads(registry.dispatch(name, args))  # noqa: E731
profile = get_provider_profile("roundhouse")
out["tools"] = sorted(n for n in registry.get_all_tool_names() if n.startswith("roundhouse_"))
out["found"] = json.loads(dispatch_tool_search({"queries": ["start a local model"]}, current_tool_defs=get_tool_definitions(quiet_mode=True, skip_tool_search_assembly=True)))["results"][0]["matches"]
out["skill"] = json.loads(skill_view("roundhouse:local-models")).get("success")
out["picker"] = [[r["slug"], r["models"]] for r in list_authenticated_providers() if r["slug"] == "roundhouse"]
runtime = resolve_runtime_provider(requested="roundhouse")
out["runtime"] = [runtime["provider"], runtime["base_url"]]
from agent.model_metadata import _infer_provider_from_url  # noqa: E402

out["others"] = [_infer_provider_from_url(f"http://{h}/v1") for h in ("127.0.0.1:11434", "localhost:1234", "127.0.0.1:8080")]
name = profile.fetch_models()[0]
out["askedBefore"] = call("roundhouse_ask", prompt="hi")

from run_agent import AIAgent  # noqa: E402

agent = AIAgent(provider="roundhouse", model=name, base_url=runtime["base_url"], api_key=runtime["api_key"], api_mode=runtime["api_mode"],
                quiet_mode=True, max_iterations=2, skip_context_files=True, skip_memory=True, skip_background_review=True)
out["answer"] = agent.run_conversation("hi")["final_response"]  # not running yet: loaded on demand

profile.picker_catalog(True)  # looks again
able = get_model_capabilities("roundhouse", name)
out["able"] = [able.supports_tools, able.supports_vision, able.context_window]
out["context"] = profile.get_model_context_length(name)
out["asked"] = call("roundhouse_ask", prompt="hi")
command = get_plugin_manager()._plugin_commands["roundhouse"]["handler"]
out["command"] = [command("status"), command(f"stop {name}"), command(f"start {name}")]
out["stopped"] = [call("roundhouse_stop", model=name).get("stopped", {}).get("model"), call("roundhouse_status")["running"][0]["state"]]

key = open(os.path.join(os.environ["ROUNDHOUSE_DATA"], "launch.key"), encoding="utf-8").read().strip()
os.environ["ROUNDHOUSE_PORT"] = "9"  # nothing answers there
profile.picker_catalog(True)
out["off"] = [call("roundhouse_status"), command("status"), profile.fetch_models()]
out["keySeen"] = key in json.dumps(out)
out["refused"] = refused
print("RESULT " + json.dumps(out))
sys.stdout.flush()
os._exit(0)
