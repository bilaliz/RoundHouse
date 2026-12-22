# RoundHouse in Hermes

RoundHouse's local models inside [Hermes Agent](https://github.com/NousResearch/hermes-agent) 0.23 or newer.

**What you see**

- **Desktop app:** a RoundHouse page and a status bar item: what runs, its speed, how full the memory is, Start and Stop, why a
  start failed, and "Use in this chat". Two entries in the command palette.
- **Any chat:** `/roundhouse`, `/roundhouse models`, `/roundhouse start <model>`, `/roundhouse stop <model>`.
- **Model list:** RoundHouse in `hermes model` and `/model`, with the models on this computer. No key, no sign-in.
- **The assistant** can look, start, stop and hand small jobs to a local model, and has a short skill about when to.
- **Web dashboard:** a RoundHouse tab.

**Install**

```
hermes plugins install bilaliz/RoundHouse/integrations/hermes/roundhouse --enable
hermes plugins install bilaliz/RoundHouse/integrations/hermes/roundhouse-provider --enable
```

From a copy of the repository on this computer (what is committed there is installed):

```
hermes plugins install "file:///path/to/RoundHouse#integrations/hermes/roundhouse" --enable
hermes plugins install "file:///path/to/RoundHouse#integrations/hermes/roundhouse-provider" --enable
```

Restart Hermes. In the desktop app, turn RoundHouse on under Capabilities, Plugins. There are two packages because Hermes loads
model providers separately and gives them no page, tools or commands. Either works without the other.

**Good to know**

- Hermes needs a context of 64,000 tokens or more for a chat. If a model has less, open Start settings for it in RoundHouse and
  raise Context length.
- With load on demand, the first answer comes after the model has loaded.
- Hermes keeps a model list for up to an hour. `/model --refresh` reads it again.
- The plugins talk only to RoundHouse on this computer. They read its key when they need it and never show, store or send it on.
- RoundHouse on another port or data folder: set `ROUNDHOUSE_PORT` and `ROUNDHOUSE_DATA` for Hermes too.

**Remove**

```
hermes plugins remove roundhouse
hermes plugins remove roundhouse-provider
```

If a RoundHouse model was Hermes' usual one, choose another with `hermes model`.
