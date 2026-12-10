/*
 * WHAT IS THIS FILE?
 *
 * It's the server entry point when building for Cloudflare. worker/index.js serves it from a Worker.
 */
import { createQwikRouter, type PlatformCloudflarePages } from '@qwik.dev/router/middleware/cloudflare-pages';
import render from './entry.ssr';

declare global {
	interface QwikRouterPlatform extends PlatformCloudflarePages {}
}

const fetch = createQwikRouter({ render });

export { fetch };
