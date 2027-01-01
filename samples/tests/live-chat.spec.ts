import { expect, test, type Page } from '@playwright/test';
import { expectPierced, failOnPageErrors, fragmentLocator } from './fragments';

// The live-chat sample: a shop, on Cloudflare Workers or Node.js, and a chat fragment. Both have a WebSocket at /live.

failOnPageErrors();

async function openShop(page: Page) {
	await page.goto('/');
	const chat = fragmentLocator(page, 'chat');
	const message = chat.getByRole('textbox', { name: 'Your message' });
	// enabled once the chat's socket is open
	await expect(chat.getByRole('button', { name: 'Send' })).toBeEnabled();
	return {
		send: async (text: string) => {
			await message.fill(text);
			await chat.getByRole('button', { name: 'Send' }).click();
		},
		messages: chat.getByRole('list', { name: 'Messages' }),
	};
}

test('the chat is pierced into the page', async ({ page }) => {
	await expectPierced(page, '/', 'chat');
});

test('the shop and the chat each use their own WebSocket at /live', async ({ page, context }) => {
	const sockets: string[] = [];
	page.on('websocket', (socket) => sockets.push(new URL(socket.url()).pathname));

	const visitor = await openShop(page);
	const otherVisitor = await openShop(await context.newPage());
	const question = `Do you ship to the moon? (${Math.random()})`;
	await visitor.send(question);
	await expect(visitor.messages).toContainText(question);
	await expect(otherVisitor.messages).toContainText(question);

	const countdown = page.locator('#countdown');
	await expect(countdown).toHaveText(/^\d\d:\d\d:\d\d$/);
	const before = await countdown.textContent();
	await expect(countdown).not.toHaveText(before!);
	await expect(visitor.messages).not.toContainText(before!);

	expect(sockets.sort()).toEqual(['/__wf/_/request/chat/live', '/live']);
});
