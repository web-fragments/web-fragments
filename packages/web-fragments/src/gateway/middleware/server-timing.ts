/**
 * Measures where the time of one request goes, for the standard `Server-Timing` response header.
 *
 * Headers are sent before the html streams, so a metric can only cover the time until a response's headers arrive.
 * On Cloudflare Workers the clock advances only with I/O, so an endpoint function that only computes takes 0 ms there.
 */
export class ServerTiming {
	#metrics: string[] = [];

	/** Starts to measure, and returns the function that ends it and adds the metric. */
	start(name: string, fragmentId?: string): () => void {
		const startTime = performance.now();
		const description = fragmentId === undefined ? '' : `;desc="${fragmentId.replace(/["\\]/g, '\\$&')}"`;
		return () => {
			const duration = Math.round((performance.now() - startTime) * 10) / 10;
			this.#metrics.push(`${name};dur=${duration}${description}`);
		};
	}

	/** Adds the metrics that are complete to the ones that the app shell or the fragment sent. */
	appendTo(headers: Headers) {
		if (this.#metrics.length) headers.append('server-timing', this.#metrics.join(', '));
	}
}
