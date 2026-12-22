"""RoundHouse inside Hermes: six tools, the /roundhouse command and one skill.

The page and the status bar item are in ``desktop/``; what they ask for is answered by ``dashboard/plugin_api.py``.
"""

from pathlib import Path

from . import command, tools


def register(ctx):
    for name, (schema, handler) in tools.TOOLS.items():
        ctx.register_tool(name=name, toolset="roundhouse", schema=schema, handler=handler)
    ctx.register_command(
        "roundhouse",
        command.run,
        description="The models on this computer: what runs, start one, stop one",
        args_hint="[status | models | start <model> | stop <model>]",
        busy_policy="dispatch",
    )
    ctx.register_skill("local-models", Path(__file__).parent / "skills" / "local-models" / "SKILL.md")
