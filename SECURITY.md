# Security policy

## Reporting a problem

Please do not open a public issue for a security problem.

Report it privately through GitHub's "Report a vulnerability" button on this
repository (Security tab). Include what you found, how to reproduce it, and
which version you used (the `version` in `package.json`).

We aim to:

- reply within 3 working days;
- confirm or rule out the problem within 10 working days;
- fix actively exploited problems within 24 hours of confirming them, and
  other serious problems within 30 days;
- credit you in the release notes, unless you would rather not be named.

## Supported versions

Only the latest release gets security fixes.

## What is in scope

- The local app (server.js, lib/, public/) and its installers.
- The engine plug-in files in engines/.
- The community site and collector in community/.

The engines themselves (llama.cpp, vLLM and others) are separate projects.
Report problems in them to their own maintainers.

## What the app sends

The app sends nothing about you unless you turn sharing on, or publish the
speed of a test yourself. It does ask:

- GitHub for new engine releases, about once an hour, and for the public figures
  of each engine's project page. Turn the release check off under Settings,
  Updates.
- Hugging Face or ModelScope for a model's public page, when it works out presets for it, and to explain the words in its
  name: for the models in a list you open, and for one of yours from there when you point at its name. A model file that
  does not say where it came from is never asked about.
- GitHub for a newer RoundHouse, only when you press Check for updates in
  Settings.

Searches and downloads go out only when you ask for them.
