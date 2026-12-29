import { describe, expect, test } from 'vitest';
import { parseRequestTag, tagUrl, type RequestTagging } from './request-tag';

describe('request tag', () => {
	test.each([
		['path', '/updates', '/__wf/_/request/cart/updates'],
		['path', '/', '/__wf/_/request/cart/'],
		['path', '/updates?room=%20a&b', '/__wf/_/request/cart/updates?room=%20a&b'],
		['query', '/updates', '/updates?__wf-fragment-id=cart'],
		['query', '/updates?room=%20a&b', '/updates?room=%20a&b&__wf-fragment-id=cart'],
	] as [RequestTagging, string, string][])('should add and remove the %s tag of %s', (tagging, original, expected) => {
		const tagged = tagUrl(new URL(original, 'wss://shop.example'), 'cart', tagging);
		expect(tagged.href).toBe(`wss://shop.example${expected}`);
		expect(parseRequestTag(tagged)).toMatchObject({ fragmentId: 'cart', tagging, pathAndSearch: original });
	});

	test.each(['path', 'query'] as const)('should encode the id in the %s tag', (tagging) => {
		const tagged = tagUrl(new URL('https://shop.example/a'), 'a/b?c&d=é', tagging);
		expect(parseRequestTag(tagged)).toMatchObject({ fragmentId: 'a/b?c&d=é', pathAndSearch: '/a' });
	});

	test('should find a query tag that is not last, as when a CDN sorts the query', () => {
		const url = new URL('https://shop.example/a?__wf-fragment-id=cart&b=1&c');
		expect(parseRequestTag(url)).toMatchObject({ fragmentId: 'cart', pathAndSearch: '/a?b=1&c' });
	});

	test.each([
		'/updates',
		'/updates?my__wf-fragment-id=cart',
		'/__wf/cart/updates',
		'/__wf/_/other/cart/updates',
		'/__wf/_/request',
		'/__wf/_/request/',
		'/__wf/_/request//updates',
		'/__wf/_/request/%E0%A4%A/updates',
		'/updates?__wf-fragment-id=%E0%A4%A',
	])('should find no tag in %s', (url) => {
		expect(parseRequestTag(new URL(url, 'https://shop.example'))).toBeNull();
	});
});
