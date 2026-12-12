const EMPTY: Uint8Array = new Uint8Array(0);

/**
 * Returns a stream of `source` in which the first occurrence of `marker` is replaced by the content of `insert`.
 *
 * Both streams are forwarded chunk by chunk as they arrive: what comes before the marker doesn't wait for `insert`, and
 * each chunk of `insert` is sent as soon as it's read. The rest of `source` follows once `insert` is done.
 *
 * Only `source` is searched, and only up to its first marker, so the marker should be unguessable (a random token) to
 * keep `source` from forging it. The content of `insert` is never searched.
 *
 * If `insert` fails partway through, the returned stream fails with the same error and `source` is cancelled. The
 * response has already started, so it can't turn into an error response anymore, and the rest of `source` can't be
 * sent safely either: `insert` may have stopped inside a tag, an attribute value, or a `<style>` or `<script>` element,
 * which would swallow the markup that follows. If `source` ends without the marker, `insert` is cancelled.
 *
 * The marker is matched as bytes, so finding it works in any ASCII compatible encoding of `source`. The bytes of
 * `insert` are passed through as they are, so they should be in the same encoding as `source`.
 */
export function spliceStream(
	source: ReadableStream<Uint8Array>,
	marker: string,
	insert: ReadableStream<Uint8Array> | null,
): ReadableStream<Uint8Array> {
	const markerBytes = new TextEncoder().encode(marker);
	const sourceReader = source.getReader();
	const insertReader = insert?.getReader();
	let state: 'searching' | 'inserting' | 'passthrough' = 'searching';
	// bytes of source held back while searching, because they could be the start of a marker split across chunks
	let heldBack = EMPTY;
	// bytes of source that came after the marker in the same chunk, sent once insert is done
	let afterMarker = EMPTY;

	const cancelInsert = (reason?: unknown) => insertReader?.cancel(reason).catch(() => {});

	return new ReadableStream<Uint8Array>({
		// Each pull enqueues at least one chunk or closes the stream, otherwise the stream would stop pulling.
		async pull(controller) {
			while (true) {
				if (state === 'inserting') {
					let result: ReadableStreamReadResult<Uint8Array>;
					try {
						result = await insertReader!.read();
					} catch (error) {
						await sourceReader.cancel(error).catch(() => {});
						throw error;
					}
					if (!result.done) {
						if (result.value.byteLength) {
							controller.enqueue(result.value);
							return;
						}
						continue;
					}
					state = 'passthrough';
					const rest = afterMarker;
					afterMarker = EMPTY;
					if (rest.byteLength) {
						controller.enqueue(rest);
						return;
					}
					continue;
				}

				let result: ReadableStreamReadResult<Uint8Array>;
				try {
					result = await sourceReader.read();
				} catch (error) {
					cancelInsert(error);
					throw error;
				}

				if (result.done) {
					if (state === 'searching') {
						cancelInsert();
						if (heldBack.byteLength) controller.enqueue(heldBack);
						heldBack = EMPTY;
					}
					controller.close();
					return;
				}

				if (state === 'passthrough') {
					controller.enqueue(result.value);
					return;
				}

				const chunk = heldBack.byteLength ? concat(heldBack, result.value) : result.value;
				heldBack = EMPTY;
				const index = indexOf(chunk, markerBytes);

				if (index !== -1) {
					afterMarker = chunk.subarray(index + markerBytes.length);
					state = insertReader ? 'inserting' : 'passthrough';
					if (!insertReader && afterMarker.byteLength) {
						controller.enqueue(concat(chunk.subarray(0, index), afterMarker));
						afterMarker = EMPTY;
						return;
					}
					if (index > 0) {
						controller.enqueue(chunk.subarray(0, index));
						return;
					}
					continue;
				}

				const keep = partialMarkerAtEnd(chunk, markerBytes);
				heldBack = chunk.subarray(chunk.byteLength - keep);
				if (chunk.byteLength > keep) {
					controller.enqueue(chunk.subarray(0, chunk.byteLength - keep));
					return;
				}
			}
		},
		async cancel(reason) {
			await Promise.all([sourceReader.cancel(reason).catch(() => {}), cancelInsert(reason)]);
		},
	});
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
	const result = new Uint8Array(a.byteLength + b.byteLength);
	result.set(a);
	result.set(b, a.byteLength);
	return result;
}

/** The index of the first occurrence of `needle` in `haystack`, or -1. */
function indexOf(haystack: Uint8Array, needle: Uint8Array): number {
	const last = haystack.byteLength - needle.byteLength;
	for (let i = haystack.indexOf(needle[0]); i !== -1 && i <= last; i = haystack.indexOf(needle[0], i + 1)) {
		let j = 1;
		while (j < needle.byteLength && haystack[i + j] === needle[j]) j++;
		if (j === needle.byteLength) return i;
	}
	return -1;
}

/** The length of the longest end of `chunk` that is the start of `marker`, shorter than the whole marker. */
function partialMarkerAtEnd(chunk: Uint8Array, marker: Uint8Array): number {
	for (let length = Math.min(marker.byteLength - 1, chunk.byteLength); length > 0; length--) {
		let j = 0;
		while (j < length && chunk[chunk.byteLength - length + j] === marker[j]) j++;
		if (j === length) return length;
	}
	return 0;
}
