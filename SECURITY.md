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

The app sends nothing about you unless you turn sharing on. It does check
GitHub for new engine releases about once an hour; turn that off under
Settings, Updates.
