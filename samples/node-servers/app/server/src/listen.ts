import http, { type RequestListener } from 'http';
import type { AddressInfo } from 'net';

/**
 * Serves the app on PORT, or else on defaultPort. If defaultPort is taken, the operating system picks a free port.
 */
export function listen(app: RequestListener, defaultPort: number) {
	const server = http.createServer(app);

	server.on('listening', () => {
		console.log(`Server running at http://127.0.0.1:${(server.address() as AddressInfo).port}`);
	});
	server.on('error', (error: NodeJS.ErrnoException) => {
		if (error.code !== 'EADDRINUSE' || process.env.PORT) throw error;
		console.log(`Port ${defaultPort} is taken, using a free one`);
		server.listen(0, '127.0.0.1');
	});

	server.listen(Number(process.env.PORT ?? defaultPort), '127.0.0.1');
}
