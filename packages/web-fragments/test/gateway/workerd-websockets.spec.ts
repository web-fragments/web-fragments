import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import type http from 'node:http';
import { createTestHarness } from 'wrangler';
import { WebSocket } from 'ws';

/**
 * Runs the gateway in workerd, the runtime of Cloudflare Workers, in front of a fragment with a Durable Object.
 * There a WebSocket is part of a Response, so a change to how the gateway copies responses can lose it.
 */

const compatibility_date = '2026-12-01';
const server = createTestHarness({
	root: import.meta.dirname,
	workers: [
		{
			config: {
				name: 'gateway',
				main: 'workerd-websockets/gateway.ts',
				compatibility_date,
				services: [{ binding: 'CART', service: 'cart' }],
			},
		},
		{
			config: {
				name: 'cart',
				main: 'workerd-websockets/fragment.js',
				compatibility_date,
				durable_objects: { bindings: [{ name: 'ROOM', class_name: 'Room' }] },
				migrations: [{ tag: 'v1', new_sqlite_classes: ['Room'] }],
			},
		},
	],
});

let origin: URL;
beforeAll(async () => {
	origin = (await server.listen()).url;
}, 60_000);
afterAll(() => server.close());

const open = (path: string) => new WebSocket(new URL(path, origin.href.replace(/^http/, 'ws')), ['v1']);

async function openRefused(path: string): Promise<http.IncomingMessage> {
	const ws = open(path);
	ws.on('error', () => {});
	const [, response] = await once(ws, 'unexpected-response');
	return response;
}

describe('WebSockets in workerd', () => {
	it.each([
		['/__wf/_/request/cart/updates?a=1', '/updates?a=1'],
		['/updates?a=1&__wf-fragment-id=cart', '/updates?a=1'],
		['/__wf/cart/updates', '/__wf/cart/updates'],
		// a path of the fragment's routes, without a tag
		['/cart/updates', '/cart/updates'],
		// endpoint functions that don't fetch
		['/__wf/_/request/returns-origin/updates', '/updates'],
		['/__wf/_/request/builds-request/updates', '/base/updates'],
	])('should connect %s to the fragment', async (path, url) => {
		const ws = open(path);
		const [greeting] = await once(ws, 'message');
		expect(JSON.parse(String(greeting))).toEqual({ name: 'cart', url, mode: 'embedded' });
		expect(ws.protocol).toBe('v1');

		const binary = Buffer.alloc(1 << 19, 7);
		ws.send(binary);
		const [echo] = await once(ws, 'message');
		expect(binary.equals(echo)).toBe(true);

		ws.send('close me');
		const [code, reason] = await once(ws, 'close');
		expect([code, String(reason)]).toEqual([4001, 'bye']);
	});

	it.each(['/__wf/_/request/nope/updates', '/updates?__wf-fragment-id=nope', '/__wf/nope/updates'])(
		'should answer %s with a 404',
		async (path) => {
			const response = await openRefused(path);
			expect(response.statusCode).toBe(404);
			expect(response.headers['x-web-fragment-id']).toBe('<none>');
		},
	);

	it('should keep the tag in a redirect', async () => {
		const response = await openRefused('/__wf/_/request/cart/redirect');
		expect(response.statusCode).toBe(302);
		expect(response.headers.location).toBe('/__wf/_/request/cart/moved');
	});
});
