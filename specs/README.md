# Living specs

Each file here describes how a significant part of Web Fragments works today, and mainly why it works that way. They are for maintainers, contributors and AI coding agents. Users of Web Fragments read the [docs](https://web-fragments.dev/documentation/) instead.

| Spec                                                                                    | Describes                                                      |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| [Fragment ids and urls](fragment-urls.md)                                               | How fragments are named, and who owns which url under `/__wf/` |
| [Request routing](request-routing.md)                                                   | Which fragment serves a request, and `routes`                  |
| [Gateway compression](gateway-compression.md)                                           | How the gateway treats `Content-Encoding`, per runtime         |
| [Script execution](../packages/web-fragments/src/elements/reframed/SCRIPT-EXECUTION.md) | How and when the scripts of a fragment run                     |
| [Patches made by fragments](fragment-patches.md)                                        | How a fragment's patches to browser APIs stay in the fragment  |

- **Read the spec before you change what it covers.** It lists the rules that have to stay true, and solutions that were tried and didn't work.
- **Update the spec in the same pull request as the code**, so that it always describes the code next to it. If the two disagree, that's a bug.
- **Add an entry to its design log** when the design changes: what changed, and what was wrong with the old way.

A spec starts with a summary, then has the rules, the design with its reasons, a map of the code, how to test a change, and the design log. An RFC is where a design is discussed, and it stays as it was when the discussion ended. The spec moves on with the code.
