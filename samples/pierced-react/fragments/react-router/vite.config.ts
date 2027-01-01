import { reactRouter } from '@react-router/dev/vite';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
	server: { host: '127.0.0.1' },
	preview: { host: '127.0.0.1' },
	build: {
		minify: false,
		// the gateway routes /__wf/<fragmentId>/ to the fragment with that id, so the assets must live there
		assetsDir: '__wf/dev.web-fragments.samples.react-router/assets',
	},
	// The Cloudflare plugin runs the React Router server build in workerd, as the Worker in cloudflare.config.ts
	plugins: [cloudflare({ viteEnvironment: { name: 'ssr' }, inspectorPort: 0 }), reactRouter()],
});
