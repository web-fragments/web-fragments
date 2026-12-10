---
'web-fragments': patch
---

fix(gateway): update path-to-regexp to 6.3.0 to fix CVE-2024-45296

`web-fragments/gateway` matches `routePatterns` with path-to-regexp, which is bundled into the package. Version 6.3.0 fixes [CVE-2024-45296](https://github.com/advisories/GHSA-9wv6-86v2-598j): a route pattern with two parameters in one path segment separated by something other than `.` (for example `/:a-:b`) compiled to a regular expression that could take very long on some request paths (ReDoS). Route matching is otherwise unchanged.
