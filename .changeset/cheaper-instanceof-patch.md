---
'web-fragments': patch
---

perf(elements): use less memory and CPU time to start a fragment

`instanceof` checks in a fragment also recognize objects of the app shell's realm, for example
`event instanceof MouseEvent`. Setting that up made the browser create every Web API constructor for each fragment. Now
about a quarter of them, such as `HTMLDivElement` and `MouseEvent`, are only created when the fragment uses them.
`instanceof` works as before.

In Chrome, this saves about 0.4 MB of memory and 3 to 5 ms of CPU time per fragment.
