import { reactRouter } from '@react-router/dev/vite';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
	build: {
		minify: false,
		// the gateway routes /_fragment/remix/* to this fragment, so its assets must live there
		assetsDir: '_fragment/remix/assets',
	},
	// The Cloudflare plugin runs the React Router server build in workerd, as the Worker in cloudflare.config.ts
	plugins: [cloudflare({ viteEnvironment: { name: 'ssr' } }), reactRouter()],
});
