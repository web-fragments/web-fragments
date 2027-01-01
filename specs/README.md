# Living specs

Each file here describes how a significant part of Web Fragments works today, and mainly why it works that way. They are for maintainers, contributors and AI coding agents. Users of Web Fragments read the [docs](https://web-fragments.dev/documentation/) instead.

| Spec                                          | Describes                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------ |
| [Gateway compression](gateway-compression.md) | How the gateway treats `Content-Encoding`, per runtime                               |
| [Request tagging](request-tagging.md)         | How a fragment's WebSockets, `EventSource` requests and beacons reach its own server |

- **Read the spec before you change what it covers.** It lists the rules that have to stay true, and solutions that were tried and didn't work.
- **Update the spec in the same pull request as the code**, so that it always describes the code next to it. If the two disagree, that's a bug.
- **Add an entry to its design log** when the design changes: what changed, and what was wrong with the old way.

A spec starts with a summary, then has the rules, the design with its reasons, a map of the code, how to test a change, and the design log. An RFC is where a design is discussed, and it stays as it was when the discussion ended. The spec moves on with the code.
