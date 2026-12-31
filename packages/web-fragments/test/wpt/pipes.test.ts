import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { sendWithPipes } from './pipes.ts';

let server: http.Server;
let origin: string;
before(async () => {
	server = http.createServer((request, response) => {
		void sendWithPipes(new URL(request.url!, 'http://127.0.0.1'), response, {
			status: 200,
			headers: { 'content-type': 'text/html' },
			body: Buffer.from('<p>{{GET[text]}}</p>'),
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

describe('pipes', () => {
	test('leave a response alone without a pipe in the url', async () => {
		const response = await fetch(`${origin}/`);
		assert.equal(response.status, 200);
		assert.equal(await response.text(), '<p>{{GET[text]}}</p>');
	});

	test('change the status and headers', async () => {
		const response = await fetch(`${origin}/?pipe=status(404)|header(X-Example,a, b)`);
		assert.equal(response.status, 404);
		assert.equal(response.headers.get('x-example'), 'a, b');
		assert.equal((await fetch(`${origin}/?pipe=status(204)`)).status, 204);
	});

	test('put values of the url into the response', async () => {
		const text = encodeURIComponent('<b>');
		assert.equal(await (await fetch(`${origin}/?pipe=sub&text=${text}`)).text(), '<p>&#60;b&#62;</p>');
		assert.equal(await (await fetch(`${origin}/?pipe=sub(none)&text=${text}`)).text(), '<p><b></p>');
	});

	test('slow a response down', async () => {
		const start = performance.now();
		assert.equal(await (await fetch(`${origin}/?pipe=trickle(d0.1)`)).text(), '<p>{{GET[text]}}</p>');
		assert.ok(performance.now() - start >= 95);
		assert.equal(await (await fetch(`${origin}/?pipe=trickle(5:d0.01:r2)`)).text(), '<p>{{GET[text]}}</p>');
		assert.ok(performance.now() - start >= 95 + 30);
	});
});
