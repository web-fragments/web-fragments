/** Tells an encoded body from text by its first bytes. br has no signature. */
export const SIGNATURES: Record<string, (head: Uint8Array) => boolean> = {
	// the gzip magic number
	gzip: ([first, second]) => first === 0x1f && second === 0x8b,
	'x-gzip': ([first, second]) => first === 0x1f && second === 0x8b,
	// a zlib header
	deflate: ([first = 0, second = 0]) => first === 0x78 && ((first << 8) | second) % 31 === 0,
	// the magic number of a zstd frame, or of a skippable frame (0x184D2A50 to 0x184D2A5F), both little-endian
	zstd: ([first = 0, second, third, fourth]) =>
		(first === 0x28 && second === 0xb5 && third === 0x2f && fourth === 0xfd) ||
		((first & 0xf0) === 0x50 && second === 0x2a && third === 0x4d && fourth === 0x18),
};

/**
 * Reads at least `length` bytes of a stream, and returns them together with a stream of all of its bytes.
 *
 * @param clientSignal aborted once the client leaves. That cancels the stream, which may never get to its first bytes,
 * and ends the wait for them. The returned stream then fails, so that nobody takes the part that arrived for all of it.
 */
export async function peek(body: ReadableStream<Uint8Array>, length: number, clientSignal?: AbortSignal) {
	const reader = body.getReader();
	let clientLeft = false;
	const cancel = () => {
		clientLeft = true;
		reader.cancel(clientSignal?.reason).catch(() => {});
	};
	if (clientSignal?.aborted) cancel();
	clientSignal?.addEventListener('abort', cancel);
	const chunks: Uint8Array[] = [];
	let size = 0;
	let done = false;
	try {
		while (size < length && !done) {
			const result = await reader.read();
			done = result.done;
			if (result.value) {
				chunks.push(result.value);
				size += result.value.length;
			}
		}
	} finally {
		// from here on, whoever reads the returned stream cancels it
		clientSignal?.removeEventListener('abort', cancel);
	}
	return {
		head: new Uint8Array(await new Blob(chunks as BlobPart[]).arrayBuffer()),
		body: clientLeft ? fail(clientSignal?.reason) : prepend(chunks, done ? undefined : reader),
	};
}

/** A stream that fails as soon as it's read. */
function fail(reason: unknown) {
	return new ReadableStream<Uint8Array>({ pull: (controller) => controller.error(reason) }, { highWaterMark: 0 });
}

/** The responses of `fetch()` whose bodies are still in use, by body. See `keepBodyReadable()`. */
const responsesOfBodies = new WeakMap<ReadableStream, Response>();

/**
 * Makes sure that the body of a response can still be read later.
 *
 * On Node.js, `fetch()` cancels the body of its response as soon as the response is garbage collected, unless somebody
 * reads the body by then. The gateway makes new responses from a body, which doesn't keep the original one in memory, and
 * reads the body only once both the app shell and the fragment have arrived. The part of the page that came first would
 * sometimes be empty, without an error.
 *
 * @returns the same response, or a copy if an app built it
 */
export function keepBodyReadable(response: Response): Response {
	const { body } = response;
	if (!body || body.locked) return response;
	if (response.url) {
		responsesOfBodies.set(body, response);
		return response;
	}
	// The app may have made this one from a response of fetch() that the gateway never sees. A body with a reader isn't
	// cancelled.
	return new Response(prepend([], body.getReader()), response);
}

/** A stream of the chunks, followed by what is left to read. */
function prepend(chunks: Uint8Array[], reader?: ReadableStreamDefaultReader<Uint8Array>) {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			chunks.forEach((chunk) => controller.enqueue(chunk));
			if (!reader) controller.close();
		},
		async pull(controller) {
			const { done, value } = await reader!.read();
			if (done) controller.close();
			else controller.enqueue(value);
		},
		cancel(reason) {
			return reader?.cancel(reason);
		},
	});
}
