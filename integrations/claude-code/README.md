# RoundHouse for Claude Code

Shows the AI models that run on your own computer beside the chat, and lets Claude hand small jobs to one of them.

## What you see

- **A panel**, opened with `/roundhouse`: what is running and how fast, how full the graphics memory is, a Stop for each
  running model, a Start for each one that fits, and the reason when one did not start. It refreshes while it is open.
- **A line under the prompt** while a local model runs, with its name and speed. No line otherwise.
- `/roundhouse start <model>`, `/roundhouse stop [model]` and `/roundhouse ask <question>`. An answer from a local model is
  shown to you. Asked in the middle of one of Claude's turns, Claude may read it too, so keep private questions for
  RoundHouse itself.
- **Tools for Claude** to see, start, stop and ask local models, and a short skill about when that is sensible.

## Install

In a terminal session:

    /plugin install roundhouse --marketplace bilaliz/RoundHouse

From a shell, also with the folder of your own copy of RoundHouse in place of `bilaliz/RoundHouse`:

    claude plugin marketplace add bilaliz/RoundHouse
    claude plugin install roundhouse@roundhouse

You need [RoundHouse](https://github.com/bilaliz/RoundHouse), opened once. The tools for Claude also need Node.js as `node`
on your PATH; the panel does not.

## Remove

    claude plugin uninstall roundhouse@roundhouse
    claude plugin marketplace remove roundhouse

## Good to know

The panel talks to RoundHouse on this computer only. It reads RoundHouse's key from RoundHouse's own folder each time, and
the key is not stored, shown, logged or given to Claude. If your RoundHouse keeps its data elsewhere, set `ROUNDHOUSE_DATA`.
