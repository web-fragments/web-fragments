# Angular 20 fragment

An Angular 20 app that the [Angular sample](../../) host embeds as a web fragment. It's rendered in the browser only, and
uses Zone.js for change detection, the default in Angular 20.

- a counter whose `(click)` handlers and `@HostListener('document:keydown')` update a plain field, so the view updates
  only through Zone.js
- client-side navigation between `/angular-v20-page` and `/angular-v20-page/details` with the Angular router

## Development

The host starts this fragment for you. To run it on its own:

```sh
pnpm buildAndServe   # production build
pnpm dev             # `ng serve`
```

Both use a free port and print the fragment's URL. To use the fragment in the host, start the host with
`ANGULAR_V20_ENDPOINT` set to that URL.

## Notes for fragments

- `deployUrl` in [`angular.json`](./angular.json) puts the fragment's scripts under
  `/__wf/dev.web-fragments.samples.angular-v20/`, the directory that the gateway routes to the fragment with this id.
- [`server.mjs`](./server.mjs) serves those files, and `index.html` for every other path, so that each of the fragment's
  routes boots the app.
