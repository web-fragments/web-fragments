import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import connect from 'connect';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { FragmentGateway } from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';

for (const framework of ['connect', 'express'] as const) {
	describe(`${framework}: a request that can't be a web Request`, () => {
		let server: http.Server;
		const rejections: unknown[] = [];
		const onRejection = (error: unknown) => rejections.push(error);

		beforeEach(async () => {
			rejections.length = 0;
			process.on('unhandledRejection', onRejection);

			const gateway = new FragmentGateway();
			gateway.registerFragment({
				fragmentId: 'test.f',
				routes: { navigations: ['/foo/:_*'], assets: ['/foo/:_*'] },
				endpoint: 'https://f.example',
			});
			const app = framework === 'connect' ? connect() : express();
			app.use(getNodeMiddleware(gateway));
			app.use((_req: http.IncomingMessage, res: http.ServerResponse) => void res.end('app shell'));
			app.use((error: Error, _req: http.IncomingMessage, res: http.ServerResponse, _next: () => void) => {
				res.statusCode = 400;
				res.end(error.name);
			});
			server = http.createServer(app);
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		});

		afterEach(() => {
			process.off('unhandledRejection', onRejection);
			server.close();
			server.closeAllConnections();
		});

		/** Sends a request that `fetch()` wouldn't send. */
		const send = (path: string, options: http.RequestOptions = {}) =>
			new Promise<string>((resolve, reject) => {
				const { port } = server.address() as AddressInfo;
				http
					.request({ host: '127.0.0.1', port, path, agent: false, timeout: 1000, ...options }, (res) => {
						text(res).then((body) => resolve(`${res.statusCode} ${body}`), reject);
					})
					.on('timeout', () => reject(new Error('no response')))
					.on('error', reject)
					.end();
			});

		for (const [description, options] of [
			['the TRACE method', { method: 'TRACE' }],
			['credentials in the Host header', { headers: { host: 'user:password@localhost' } }],
		] as const) {
			it(`should pass a request with ${description} to the app's error handler, and keep serving`, async () => {
				expect(await send('/foo/page', options)).toBe('400 TypeError');
				expect(await send('/other')).toBe('200 app shell');
				expect(rejections).toEqual([]);
			});
		}
	});
}
