import { initializeWebFragments } from 'web-fragments';

initializeWebFragments();

// The shop's own WebSocket. The chat fragment has one at the same path, which reaches the chat's server.
const socket = new WebSocket('/live');
socket.addEventListener('message', ({ data }) => {
	document.querySelector('#countdown')!.textContent = data;
});
