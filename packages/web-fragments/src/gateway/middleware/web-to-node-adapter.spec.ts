import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { webToNodeMiddleware } from './web-to-node-adapter';

describe('webToNodeMiddleware()', () => {
	const servers: http.Server[] = [];

	afterEach(async () => {
		await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
	});

	async function listen(middleware: ReturnType<typeof webToNodeMiddleware>) {
		const server = http.createServer((req, res) => middleware(req, res, () => res.end('next')));
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	}

	test('aborts only the failing response when its body errors midway, and keeps serving', async () => {
		let requestCount = 0;
		const base = await listen(
			webToNodeMiddleware(async () => {
				if (++requestCount > 1) return new Response('ok');

				// the first response sends a chunk, then its body errors
				const failingBody = new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode('partial'));
						setTimeout(() => controller.error(new Error('upstream connection dropped')), 20);
					},
				});
				return new Response(failingBody);
			}),
		);

		// the client sees an aborted response, not a hung or crashed gateway
		await expect(fetch(base).then((res) => res.text())).rejects.toThrow();

		// the same gateway still serves the next request
		expect(await fetch(base).then((res) => res.text())).toBe('ok');
	});
});
