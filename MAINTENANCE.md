# Keeping the project up to date

This page says what we update regularly, how often, and when we drop support for an old version. For how to set up the repo and run the tests, see [AGENTS.md](./AGENTS.md#setup-and-commands).

We update in small steps, so that a failure is easy to trace to its cause. Security fixes that affect us or our users don't wait for the schedule.

## What we update, and how often

| What                                                                                          | Where the version is                                       | How often                                               |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------- |
| Playwright, and with it the Chromium, Firefox and WebKit we test in                           | `@playwright/test` in the catalog of `pnpm-workspace.yaml` | Every minor release, about once a month                 |
| [web-platform-tests](./packages/web-fragments/test/wpt/README.md#updating-web-platform-tests) | the `third_party/wpt` submodule                            | Every two weeks                                         |
| Dependencies of the published package (`@web-fragments/html-rewriter`, `writable-dom`)        | `packages/web-fragments/package.json`                      | Monthly, or sooner for a fix we need                    |
| Build and test tools (Vite, Vitest, TypeScript, wrangler and others)                          | the catalog, and each `package.json`                       | Monthly                                                 |
| Dependencies of the docs and samples                                                          | the catalog, and each `package.json`                       | Monthly                                                 |
| pnpm                                                                                          | `packageManager` in the root `package.json`                | Monthly                                                 |
| GitHub Actions                                                                                | `.github/workflows/`, pinned to major versions             | Monthly check for new majors                            |
| Cloudflare Workers compatibility dates                                                        | `wrangler.jsonc` files                                     | Every six months                                        |
| Node.js versions                                                                              | see [Node.js](#nodejs)                                     | When a major version is released or reaches end of life |
| Minimum browser versions                                                                      | see [Browsers](#browsers)                                  | When our code needs a newer API                         |

`pnpm outdated -r` lists the outdated npm packages.

- **Separate PRs:** Playwright, web-platform-tests, pnpm, and each major version get a PR of their own. A new browser and new tests can both change the web-platform-tests results, so updating them separately shows which one did. Other minor and patch updates can share a PR.
- **Very new releases:** pnpm doesn't install a version until 24 hours after it was published, which protects us from compromised releases. Take the previous version, or wait a day, rather than adding an exemption.
- **Old versions on purpose:** some samples show that fragments can run older frameworks, such as Angular 20 and 21 or Qwik 1. The catalogs in `pnpm-workspace.yaml` say why. Give those patch updates, but don't move them to a new major version.

## Who opens the pull requests

[Renovate](https://docs.renovatebot.com/) does, so that nobody has to remember the schedule. We review and merge them. Its config, [`.github/renovate.json5`](./.github/renovate.json5), implements the policy on this page, so change the two together.

Renovate also opens a pull request right away when GitHub reports a vulnerability in a package that we list ourselves. Indirect dependencies get their fixes from a monthly refresh of the lockfile.

Some updates need our judgment or more than a new version number, so we still do them by hand: web-platform-tests, compatibility dates, minimum browser versions, and dropping a Node.js version.

### Why Renovate and not Dependabot

Dependabot is built into GitHub, so it would be the simpler choice. In December 2026 we chose Renovate, because we need three things that Dependabot can't do:

| We need                                               | Dependabot                                                                                                                                                    | Renovate                                 |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Update pnpm itself, in the `packageManager` field     | No, [it's a feature request](https://github.com/dependabot/dependabot-core/issues/4830)                                                                       | Yes                                      |
| Update the newest Node.js version in `ci.yml`         | No, it only knows fixed file formats                                                                                                                          | Yes, with a pattern we write             |
| Playwright right away, and other npm packages monthly | No, [all npm packages in a directory share a schedule](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference) | Yes, each rule can have its own schedule |

Both can group updates, run monthly, and wait before they use a new release, so that didn't decide it.

The price is a third-party app with write access to this repo, where it creates `renovate/*` branches. Running Renovate ourselves would avoid that app, but then we'd have to maintain a bot account and its token. If Dependabot closes these gaps, we should reconsider.

Dependabot alerts stay on, because Renovate reads them. Dependabot's own pull requests stay off, and there is no `dependabot.yml`, so that we don't get every update twice.

## Browsers

We test in the browser versions that Playwright ships. Chrome and Firefox have both released a new version about every two weeks since September 2026, while Playwright has a minor release every four to six weeks. So our tests run a few weeks behind the newest browsers, which is a good trade for reproducible results. If a new browser version breaks Web Fragments, we don't wait for Playwright to fix it.

The oldest browsers we support are a separate question. We're agreeing on a rule in [#439](https://github.com/web-fragments/web-fragments/issues/439), which proposes [Baseline Widely available](https://web.dev/baseline): we may require a feature 30 months after all major browsers support it, and anything newer needs a fallback. More features qualify every month, but that alone is no reason to raise the minimum versions. We raise them only when our code gets something out of it, and treat it as a change to the supported environments.

## Node.js

We support every Node.js LTS version until the Node.js project ends its support, and test on two versions in CI: the oldest LTS we support, and the newest stable release.

| Node.js | Released   | LTS from   | End of life    | What we do                                |
| ------- | ---------- | ---------- | -------------- | ----------------------------------------- |
| 22      | 2024-04-24 | 2024-10-29 | **2027-04-30** | Oldest supported version, tested in CI    |
| 24      | 2025-05-06 | 2025-10-28 | 2028-04-30     | Supported, becomes the oldest in May 2027 |
| 26      | 2026-05-05 | 2026-10-28 | 2029-04-30     | Supported, newest version tested in CI    |
| 27      | 2027-04-22 | 2027-10-20 | 2030-04-30     | Add to CI when it's released              |

The dates come from the [Node.js release schedule](https://github.com/nodejs/Release#release-schedule), which can change. From 27 on, Node.js has one major version a year, released in April, and every one becomes LTS in October. So each spring brings a version to add and one to drop.

### When a new version is released

Move the `stable-v…` entries in `.github/workflows/ci.yml` to it, within about two weeks. Renovate opens the pull request. If a dependency doesn't support it yet, open an issue and try again at the next monthly update.

### When a version reaches end of life

We can drop it from that day on, and not earlier. While we're on 0.x, do it in the next minor release, not in a patch.

> **To decide after 1.0:** dropping a Node.js version in a minor release may be too aggressive for a stable package. Once 1.0 is out and stable, we'll revisit this rule, with a focus on a predictable cadence and enterprise-level stability and support.

What to change:

1. Move the `lts-v…` entries in `ci.yml`, and `node-version` in all workflows, to the next LTS version.
2. Update the Node.js range in `engines` in the root and docs `package.json`, and `@types/node` everywhere.
3. Raise the TypeScript `lib` and `target` if both the new oldest Node.js and our oldest browsers support a newer ECMAScript edition ([how](./AGENTS.md#code-conventions)).
4. Search for the old version (`git grep -n 'Node.js 22'`) to update the READMEs, docs and `AGENTS.md`, and to find workarounds that can go. For example, only Node.js 22 needs `urlpattern-polyfill`.
5. Add a changeset that tells users which version they need now, and update the table above.

Removing something users can see, such as a peer dependency, is also a [public API change](./AGENTS.md#guardrails-for-agents) and needs the usual sign-off.
