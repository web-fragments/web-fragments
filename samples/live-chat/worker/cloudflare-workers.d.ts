// The Worker is type-checked with the DOM's types instead of the Workers runtime's, so declare what it uses of those.
declare module 'cloudflare:workers' {
	/** The bindings in wrangler.jsonc */
	export const env: {
		ASSETS: { fetch(request: Request): Promise<Response> };
		CHAT: { fetch(request: Request): Promise<Response> };
	};
}

declare class WebSocketPair {
	0: WebSocket;
	1: WebSocket & { accept(): void };
}
