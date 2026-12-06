# Web Fragments plugin for Claude Code

Skills that help you build apps with [Web Fragments](https://web-fragments.dev) in [Claude Code](https://claude.com/claude-code).

## Install

In Claude Code:

```
/plugin marketplace add web-fragments/web-fragments
/plugin install web-fragments@web-fragments
```

Or from your shell:

```sh
claude plugin marketplace add web-fragments/web-fragments
claude plugin install web-fragments@web-fragments
```

## Skills

Claude picks these up on its own when they fit your request, or you can run them directly.

| Skill                                 | What it does                                                                                                    |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `/web-fragments:init-fragment`        | Scaffolds gateway registration, app shell placeholder, and fragment HTML for a new fragment                     |
| `/web-fragments:gateway-config`       | Reviews or generates your `FragmentGateway` configuration and flags deprecated fields or missing error handlers |
| `/web-fragments:debug-fragment`       | Diagnoses invisible fragments, broken piercing, FOUC, JS isolation failures, and CSP/iframe blocks              |
| `/web-fragments:migrate-to-fragments` | Analyzes an existing app and produces a phased extraction plan                                                  |
| `/web-fragments:fragment-csp`         | Generates and audits Content Security Policy headers for the iframe-based isolation model                       |
| `/web-fragments:fragment-perf`        | Audits your setup for piercing, streaming, caching, and route pattern issues                                    |

## Contributing

The skills live in [`skills/`](./skills/), one `<name>/SKILL.md` per skill. Keep them in sync with the public API in [`packages/web-fragments`](../../packages/web-fragments/) when it changes.
