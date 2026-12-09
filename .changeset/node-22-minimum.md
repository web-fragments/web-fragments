---
'web-fragments': minor
---

Node.js 22 is now the minimum supported version for `web-fragments/gateway` and `web-fragments/gateway/node`

Node.js 20 reached end of life on 2026-04-30 and is no longer tested or supported. The gateway is now tested on Node.js 22, the oldest Node.js LTS line still supported upstream, and on Node.js 26, the newest stable release. Nothing in the package changed, and it doesn't declare an `engines` field, so installs on Node.js 20 still work, but problems specific to Node.js 20 won't be fixed. If your gateway runs on Node.js 20, upgrade to Node.js 22 or newer.
