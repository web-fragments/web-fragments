/** Functions that specs run in a page or a fragment. The servers answer with their name, see server.ts. */

export type Answer = { name: string; url: string; seenUrl: string };

/** Runs in the page or a fragment: opens a WebSocket and returns the first message. */
export const openSocket = (url: string) =>
	new Promise<Answer>((resolve, reject) => {
		const socket = new WebSocket(url);
		socket.onerror = () => reject(new Error('the socket failed'));
		socket.onmessage = ({ data }) => {
			resolve({ ...JSON.parse(data), seenUrl: socket.url });
			socket.close();
		};
	});

export const openEventSource = (url: string) =>
	new Promise<Answer>((resolve, reject) => {
		const source = new EventSource(url);
		source.onerror = () => reject(new Error('the event source failed'));
		source.onmessage = ({ data }) => {
			resolve({ ...JSON.parse(data), seenUrl: source.url });
			source.close();
		};
	});
