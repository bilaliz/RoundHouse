# RoundHouse for Codex

Lets Codex see, start, stop and ask the AI models that run on your own computer.

## What you see

- Six tools from RoundHouse: what is running and how fast, which models fit, start, stop, ask one, and why a start failed.
- A short skill that tells Codex when a local model is a sensible helper, and that you decide about starting and stopping.

Try "What is running in RoundHouse?" or "Use a local model to sort these file names".

## Install

    codex plugin marketplace add bilaliz/RoundHouse
    codex plugin add roundhouse@roundhouse

With your own copy of RoundHouse, give its folder in place of `bilaliz/RoundHouse`. Start Codex again afterwards.
`codex mcp list` shows the server.

You need [RoundHouse](https://github.com/bilaliz/RoundHouse), opened once, and Node.js as `node` on your PATH. Without
RoundHouse the tools say how to get it.

## Remove

    codex plugin remove roundhouse@roundhouse
    codex plugin marketplace remove roundhouse

Your normal model and sign-in in Codex are not changed.
