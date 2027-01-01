/**
 * WHAT IS THIS FILE?
 *
 * SSR renderer function, used by Qwik Router.
 *
 * Note that this is the only place the Qwik renderer is called.
 * On the client, containers resume and do not call render.
 */
import { createRenderer } from '@qwik.dev/router';
import Root from './root';

export default createRenderer((opts) => {
	const requestHeaders = opts.serverData.requestHeaders;
	/**
	 * Qwik needs to know what's the origin URL on the client-side so that it can correctly form all urls
	 * and perform routing.
	 *
	 * Since a fragment can be exposed via multiple origins (e.g. two different shell apps) we can't hardcode this URL.
	 *
	 * WF Gateway will pass the info about the original request via x-forwarded- headers which we can use to construct
	 * the origin URL.
	 */
	const originUrl =
		requestHeaders['x-forwarded-host'] && requestHeaders['x-forwarded-proto']
			? // try to read x-forwarded-* headers
				`${requestHeaders['x-forwarded-proto']}://${requestHeaders['x-forwarded-host']}`
			: // fall back on the original url of the qwik server
				opts.serverData.url;

	return {
		jsx: <Root />,
		options: {
			...opts,
			base: '/__wf/dev.web-fragments.samples.qwik-v2/assets/build/',
			// Use container attributes to set attributes on the html tag.
			containerAttributes: {
				lang: 'en-us',
				...opts.containerAttributes,
			},
			serverData: {
				...opts.serverData,
				url: originUrl,
			},
		},
	};
});
