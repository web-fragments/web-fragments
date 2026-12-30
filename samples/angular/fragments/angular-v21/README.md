# Angular 21 fragment

An Angular 21 app that the [Angular sample](../../) host embeds as a web fragment. It's rendered on the server, hydrated
in the browser, and uses Zone.js for change detection, like many apps that upgraded from older Angular versions.

- a counter whose `(click)` handlers and `@HostListener('document:keydown')` update a plain field, so the view updates
  only through Zone.js
- client-side navigation between `/angular-v21-page` and `/angular-v21-page/details` with the Angular router

## Development

The host starts this fragment for you. To run it on its own:

```sh
pnpm buildAndServe   # production build
pnpm dev             # `ng serve`
```

Both use a free port and print the fragment's URL. To use the fragment in the host, start the host with
`ANGULAR_V21_ENDPOINT` set to that URL.

## Notes for fragments

- `deployUrl` in [`angular.json`](./angular.json) puts the fragment's scripts and styles under
  `/__wf/dev.web-fragments.samples.angular-v21/`, the directory that the gateway routes to the fragment with this id, and
  [`src/server.ts`](./src/server.ts) serves the build output there.
- `security.allowedHosts` in `angular.json` allows `127.0.0.1`, the host name of the fragment's endpoint in the gateway.
  Without it, Angular renders the fragment in the browser only.
