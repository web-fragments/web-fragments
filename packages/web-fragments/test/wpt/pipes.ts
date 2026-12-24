import type http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Tests can ask the server of web-platform-tests to change a response with a `pipe` in the url, such as
 * `?pipe=trickle(d1)|status(404)`. This does the ones that tests use the most: `trickle`, `status`, `header` and `sub`.
 *
 * See https://web-platform-tests.org/writing-tests/server-pipes.html
 */
export async function sendWithPipes(
	url: URL,
	response: http.ServerResponse,
	{ status, headers, body }: { status: number; headers: http.OutgoingHttpHeaders; body: Buffer },
) {
	let trickle: string[] = [];
	for (const [, name, argument] of (url.searchParams.get('pipe') ?? '').matchAll(/(\w+)(?:\(([^)]*)\))?/g)) {
		if (name === 'status') status = Number(argument);
		if (name === 'trickle') trickle = argument.split(':');
		if (name === 'header') {
			const [, header, value] = argument.match(/^([^,]+),(.*)$/) ?? [];
			if (header) headers = { ...headers, [header.trim().toLowerCase()]: value.replace(/,(True|False)$/, '').trim() };
		}
		if (name === 'sub') {
			const escape = argument === 'none' ? (value: string) => value : escapeHtml;
			const substitute = (_: string, key: string) => escape(url.searchParams.get(key) ?? '');
			body = Buffer.from(body.toString('utf8').replace(/\{\{GET\[([^\]]+)\]\}\}/g, substitute));
		}
	}

	// `d1` waits for a second, `20` sends 20 bytes, and `r2` repeats the last two steps until everything is sent
	let sent = 0;
	for (let i = 0; i < trickle.length && sent < body.length && !response.destroyed; i++) {
		const [, kind, amount] = trickle[i].match(/^([dr]?)([\d.]+)$/) ?? [];
		if (kind === 'd') {
			await sleep(Number(amount) * 1_000);
		} else if (kind === 'r') {
			i -= Number(amount) + 1;
		} else if (amount) {
			if (!response.headersSent) response.writeHead(status, headers);
			response.write(body.subarray(sent, (sent += Number(amount))));
		}
	}
	if (!response.headersSent) response.writeHead(status, headers);
	response.end([204, 304].includes(status) ? undefined : body.subarray(sent));
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => `&#${character.codePointAt(0)};`);
