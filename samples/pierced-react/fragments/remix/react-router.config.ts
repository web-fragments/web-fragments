import type { Config } from '@react-router/dev/config';

export default {
	ssr: true,
	// Load the whole route manifest up front. Lazy route discovery would fetch /__manifest from the
	// host's origin, which the gateway doesn't route to this fragment.
	routeDiscovery: { mode: 'initial' },
} satisfies Config;
