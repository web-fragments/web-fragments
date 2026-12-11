// The Worker is type-checked with the DOM's types instead of the Workers runtime's, so declare what it uses of those.
declare module 'cloudflare:workers' {
	/** The bindings in cloudflare.config.ts that the Worker reads outside of its fetch handler */
	export const env: {
		REACT_ROUTER_ENDPOINT: string;
		QWIK_V1_ENDPOINT: string;
		QWIK_V2_ENDPOINT: string;
		PARTY_BUTTON_ENDPOINT: string;
	};
}
