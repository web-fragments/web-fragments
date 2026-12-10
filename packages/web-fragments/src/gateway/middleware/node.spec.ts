import http from 'node:http';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { FragmentGateway } from '../fragment-gateway';
import { urlPatternLoader } from '../url-pattern';
import { getNodeMiddleware } from './node';

describe('getNodeMiddleware()', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('waits for URLPattern to load before matching a request', async () => {
		// simulate Node.js 22, where URLPattern comes from a polyfill that is loaded asynchronously
		const { get, load } = urlPatternLoader;
		let loaded = false;
		vi.spyOn(urlPatternLoader, 'isReady').mockImplementation(() => loaded);
		vi.spyOn(urlPatternLoader, 'load').mockImplementation(() =>
			loaded ? undefined : Promise.resolve(load()).then(() => void (loaded = true)),
		);
		vi.spyOn(urlPatternLoader, 'get').mockImplementation(() => {
			if (!loaded) throw new Error('URLPattern is not loaded yet');
			return get();
		});

		const gateway = new FragmentGateway();
		gateway.registerFragment({ fragmentId: 'f', routePatterns: ['/foo/:_*'], endpoint: 'https://f.example' });
		const middleware = getNodeMiddleware(gateway);

		const request = { url: '/bar', headers: {}, socket: {} } as unknown as http.IncomingMessage;
		const response = { setHeader: vi.fn() } as unknown as http.ServerResponse;
		const next = vi.fn();
		await middleware(request, response, next);

		expect(next).toHaveBeenCalledOnce();
		expect(response.setHeader).toHaveBeenCalledWith('x-web-fragment-id', '<app-shell>');
	});
});
