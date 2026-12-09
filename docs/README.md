# Web Fragments documentation site

To contribute, follow our [guidelines](./src/pages/contributing/guidelines.md)

## Building this site

```bash
pnpm i && pnpm dev
```

## Deploying this site

Every push to `main` that changes the docs deploys the site to https://web-fragments.dev. To deploy by hand:

```bash
pnpm build && pnpm run deploy
```

## Previewing pull requests

Pull requests that change the docs get a preview of the site, and a comment with its URL (`https://pr-<number>-web-fragments-dev.<subdomain>.workers.dev`), which updates with every push. Previews of pull requests by maintainers (anyone with write access to the repository) deploy automatically. For other pull requests, a maintainer reviews the changes and adds the `docs preview` label; the label is removed after each preview, so a new push needs the label again.

Have a great time! ❤️‍🔥
