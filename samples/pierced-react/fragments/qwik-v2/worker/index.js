// Qwik Router's Cloudflare Pages adapter builds the server into server/ and exports its handler as a named
// `fetch`. A Worker needs a default export.
import { fetch } from '../server/entry.cloudflare-pages.js';

export default { fetch };
