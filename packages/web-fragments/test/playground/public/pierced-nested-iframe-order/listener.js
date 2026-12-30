window.addEventListener('message', (event) => {
	if (event.data?.from) window.events.push(`${event.data.from} message`);
});
