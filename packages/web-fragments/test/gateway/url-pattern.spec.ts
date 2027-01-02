import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FragmentGateway } from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { getWebMiddleware } from '../../src/gateway/middleware/web';
import { urlPatternLoader } from '../../src/gateway/url-pattern';
import connect from 'connect';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

function createGateway(routePattern: string) {
	const gateway = new FragmentGateway();
	gateway.registerFragment({
		fragmentId: 'test.f',
		routes: { navigations: [routePattern], assets: [routePattern] },
		endpoint: 'https://f.example',
	});
	return gateway;
}

describe('requests that route patterns cannot be matched for', () => {
	const unhandledRejections: unknown[] = [];
	const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason);

	beforeEach(() => {
		unhandledRejections.length = 0;
		process.on('unhandledRejection', onUnhandledRejection);
	});

	afterEach(() => {
		process.off('unhandledRejection', onUnhandledRejection);
		vi.restoreAllMocks();
	});

	/** Simulates Node.js 22 without urlpattern-polyfill installed. */
	function simulateMissingPolyfill() {
		const error = new Error('Run `npm install urlpattern-polyfill`');
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(urlPatternLoader, 'isReady').mockReturnValue(false);
		vi.spyOn(urlPatternLoader, 'load').mockImplementation(() => Promise.reject(error));
		return error;
	}

	/** Simulates Node.js 22, where an invalid route pattern is only found when it's first matched. */
	function createGatewayWithInvalidPattern() {
		const isReady = vi.spyOn(urlPatternLoader, 'isReady').mockReturnValue(false);
		const gateway = createGateway('/:a([b-a])');
		isReady.mockRestore();
		return gateway;
	}

	for (const [framework, createApp] of [
		['connect', () => connect()],
		['express', () => express()],
	] as const) {
		async function request(gateway: FragmentGateway) {
			const app = createApp() as connect.Server;
			const errors: unknown[] = [];
			// oxlint-disable-next-line typescript/no-misused-promises -- pass it like apps do, a rejection is what we test for
			app.use(getNodeMiddleware(gateway));
			app.use((error: unknown, _req: unknown, res: http.ServerResponse, _next: unknown) => {
				errors.push(error);
				res.statusCode = 500;
				res.end();
			});
			const server = http.createServer(app);
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
			try {
				const { port } = server.address() as AddressInfo;
				const status = await new Promise((resolve, reject) => {
					http
						.get({ host: '127.0.0.1', port, path: '/foo' }, (res) => {
							res.resume();
							res.on('end', () => resolve(res.statusCode));
						})
						.on('error', reject);
				});
				// unhandled rejections are reported after the microtask queue drains
				await new Promise((resolve) => setImmediate(resolve));
				return { status, errors };
			} finally {
				await new Promise((resolve) => server.close(resolve));
			}
		}

		it(`should go to the ${framework} error handler when the URLPattern polyfill is not installed`, async () => {
			const error = simulateMissingPolyfill();
			expect(await request(createGateway('/foo'))).toEqual({ status: 500, errors: [error] });
			expect(unhandledRejections).toEqual([]);
		});

		it(`should go to the ${framework} error handler when a route pattern turns out to be invalid`, async () => {
			const { status, errors } = await request(createGatewayWithInvalidPattern());
			expect(status).toBe(500);
			expect(errors).toEqual([
				expect.objectContaining({ message: expect.stringContaining('route pattern "/:a([b-a])" of fragment') }),
			]);
			expect(unhandledRejections).toEqual([]);
		});
	}

	it('should reject the promise of the web middleware, which its server handles', async () => {
		const error = simulateMissingPolyfill();
		const middleware = getWebMiddleware(createGateway('/foo'));
		const next = vi.fn(async () => new Response('app shell'));

		await expect(middleware(new Request('http://localhost/foo'), next)).rejects.toBe(error);
		expect(next).not.toHaveBeenCalled();
	});
});
