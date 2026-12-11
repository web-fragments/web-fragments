// Serves the fragment's client-side rendered build: its scripts and styles under the deployUrl in angular.json,
// and index.html for every other path, so that each of the fragment's routes boots the app.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

const port = Number(process.env.PORT || 4202);
const root = join(import.meta.dirname, 'dist/angular-v20/browser');
const assetsPrefix = '/__wf/dev.web-fragments.samples.angular-v20/';
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.ico': 'image/x-icon' };

createServer(async (req, res) => {
	const { pathname } = new URL(req.url, 'http://localhost');
	let file = join(root, 'index.html');
	if (pathname.startsWith(assetsPrefix)) {
		let assetPath;
		try {
			assetPath = decodeURIComponent(pathname.slice(assetsPrefix.length));
		} catch {
			// a malformed escape sequence, such as `%E0%A4%A`
			res.writeHead(400).end();
			return;
		}
		file = join(root, normalize(assetPath));
		if (!file.startsWith(root + sep) || !(await stat(file).catch(() => null))?.isFile()) {
			res.writeHead(404).end();
			return;
		}
	}
	res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
	createReadStream(file).pipe(res);
}).listen(port, () => console.log(`Angular 20 fragment listening on http://localhost:${port}`));
