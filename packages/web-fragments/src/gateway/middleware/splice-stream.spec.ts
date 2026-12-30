import { describe, it, expect, vi } from 'vitest';
import { spliceStream } from './splice-stream';

const encoder = new TextEncoder();
const MARKER = '<!--wf-fragment-1234-->';

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
}

/** Splits a string into chunks of the given size. */
function chunked(text: string, size: number): string[] {
	const chunks = [];
	for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
	return chunks;
}

async function text(stream: ReadableStream<Uint8Array>) {
	return new Response(stream).text();
}

describe('spliceStream', () => {
	it('should replace the marker with the inserted stream', async () => {
		const result = spliceStream(streamOf(`before${MARKER}after`), MARKER, streamOf('<p>a</p>', '<p>b</p>'));
		expect(await text(result)).toBe('before<p>a</p><p>b</p>after');
	});

	it('should find a marker split across chunks at any position', async () => {
		const source = `<html><body>before${MARKER}after</body></html>`;
		for (let size = 1; size <= MARKER.length + 1; size++) {
			const result = spliceStream(streamOf(...chunked(source, size)), MARKER, streamOf('<p>inserted</p>'));
			expect(await text(result), `chunks of ${size}`).toBe('<html><body>before<p>inserted</p>after</body></html>');
		}
	});

	it('should send what comes before the marker without waiting for the inserted stream', async () => {
		let releaseInsert!: () => void;
		const insert = new ReadableStream<Uint8Array>({
			async start(controller) {
				controller.enqueue(encoder.encode('<p>first</p>'));
				await new Promise<void>((resolve) => (releaseInsert = resolve));
				controller.enqueue(encoder.encode('<p>second</p>'));
				controller.close();
			},
		});
		const reader = spliceStream(streamOf(`before${MARKER}after`), MARKER, insert).getReader();
		const decoder = new TextDecoder();

		let received = '';
		while (!received.includes('<p>first</p>')) {
			const { done, value } = await reader.read();
			expect(done).toBe(false);
			received += decoder.decode(value, { stream: true });
		}
		expect(received).toBe('before<p>first</p>');

		releaseInsert();
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			received += decoder.decode(value, { stream: true });
		}
		expect(received).toBe('before<p>first</p><p>second</p>after');
	});

	it('should replace only the first marker and leave marker-like text in the inserted stream alone', async () => {
		const result = spliceStream(
			streamOf(`<!--wf-fragment-forged-->before${MARKER}after${MARKER}`),
			MARKER,
			streamOf(`<p>${MARKER}</p>`),
		);
		expect(await text(result)).toBe(`<!--wf-fragment-forged-->before<p>${MARKER}</p>after${MARKER}`);
	});

	it('should pass bytes that aren’t text through unchanged', async () => {
		const bytes = new Uint8Array([0xff, 0x00, 0xfe, ...encoder.encode(MARKER), 0x80, 0x81]);
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(bytes);
				controller.close();
			},
		});
		const result = spliceStream(source, MARKER, streamOf('x'));
		expect(new Uint8Array(await new Response(result).arrayBuffer())).toEqual(
			new Uint8Array([0xff, 0x00, 0xfe, 0x78, 0x80, 0x81]),
		);
	});

	it('should remove the marker when the inserted stream is empty', async () => {
		const result = spliceStream(streamOf(`before|${MARKER}|after`), MARKER, streamOf());
		expect(await text(result)).toBe('before||after');
	});

	it('should pass the stream through and cancel the inserted stream when the marker never comes', async () => {
		const cancel = vi.fn();
		const insert = new ReadableStream<Uint8Array>({ cancel });
		const source = '<html><body>no marker <!--wf-fragment-12'; // ends with what could have been the start of the marker
		const result = spliceStream(streamOf(...chunked(source, 3)), MARKER, insert);
		expect(await text(result)).toBe(source);
		expect(cancel).toHaveBeenCalled();
	});

	it('should fail and cancel the source when the inserted stream fails partway through', async () => {
		const failure = new Error('fragment connection reset');
		let pulls = 0;
		// error on the second pull, so that the first chunk is read before the error discards the queue
		const insert = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (pulls++ === 0) controller.enqueue(encoder.encode('<p>partial</p><div class="ab'));
				else controller.error(failure);
			},
		});
		const sourceCancel = vi.fn();
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(`before${MARKER}after`));
			},
			cancel: sourceCancel,
		});
		const reader = spliceStream(source, MARKER, insert).getReader();
		const decoder = new TextDecoder();

		let received = '';
		await expect(
			(async () => {
				while (true) {
					const { done, value } = await reader.read();
					if (done) return;
					received += decoder.decode(value, { stream: true });
				}
			})(),
		).rejects.toBe(failure);
		// the rest of the source never follows the cut-off attribute
		expect(received).toBe('before<p>partial</p><div class="ab');
		expect(sourceCancel).toHaveBeenCalledWith(failure);
	});

	it('should cancel both streams when the result is cancelled while it waits for the inserted stream', async () => {
		const sourceCancel = vi.fn();
		const insertCancel = vi.fn();
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(`before${MARKER}after`));
			},
			cancel: sourceCancel,
		});
		// never sends anything, so the result waits on a pending read
		const insert = new ReadableStream<Uint8Array>({ cancel: insertCancel });
		const reader = spliceStream(source, MARKER, insert).getReader();
		expect(new TextDecoder().decode((await reader.read()).value)).toBe('before');
		const pendingRead = reader.read();
		await reader.cancel('client went away');
		expect(await pendingRead).toEqual({ done: true, value: undefined });
		expect(sourceCancel).toHaveBeenCalledWith('client went away');
		expect(insertCancel).toHaveBeenCalledWith('client went away');
	});

	it('should cancel both streams when the result is cancelled', async () => {
		const sourceCancel = vi.fn();
		const insertCancel = vi.fn();
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(`before${MARKER}`));
			},
			cancel: sourceCancel,
		});
		const insert = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode('<p>first</p>'));
			},
			cancel: insertCancel,
		});
		const reader = spliceStream(source, MARKER, insert).getReader();
		await reader.read();
		await reader.read();
		await reader.cancel('client went away');
		expect(sourceCancel).toHaveBeenCalledWith('client went away');
		expect(insertCancel).toHaveBeenCalledWith('client went away');
	});

	it('should cancel the inserted stream when the source fails', async () => {
		const insertCancel = vi.fn();
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.error(new Error('app shell failed'));
			},
		});
		const insert = new ReadableStream<Uint8Array>({ cancel: insertCancel });
		await expect(text(spliceStream(source, MARKER, insert))).rejects.toThrow('app shell failed');
		expect(insertCancel).toHaveBeenCalled();
	});
});
