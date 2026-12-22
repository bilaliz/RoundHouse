---
name: local-models
description: When to hand a job to a model on this computer through RoundHouse, and how.
---

# Handing work to a local model

A local model costs nothing to ask and nothing leaves this computer. It is smaller than you and sees only what you send.

Good jobs for `roundhouse_ask`:

- Short, repeated work on text you already have: summarise, sort, extract, translate, reword.
- Text the person wants kept on this computer. If you are not running here yourself, you have already read what you paste
  in, so say so when privacy is the reason.
- A second opinion the person asked for.

Keep for yourself: work that needs files, tools, the web or this conversation, and anything where a mistake is costly.

How:

1. `roundhouse_status` shows what runs. If a model is ready, use it.
2. If none is, ask the person before `roundhouse_start`: loading takes time and memory. Choose one whose `fit` is `fits`.
3. Put the whole job in `prompt`, with every text it needs, and say what form the answer should have.
4. Check the answer before you use it, and tell the person which model gave it.

If a start fails, `roundhouse_why` gives the reason. Tell it as it is and offer the next step it names. Never stop a model you
were not asked to stop. If RoundHouse is not running, say so once and do the job yourself.
