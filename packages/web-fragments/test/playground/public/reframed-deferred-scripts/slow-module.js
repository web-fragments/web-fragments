window.log(`slow module (last element parsed: ${!!document.querySelector('#last-element')})`);

// Like the party button demo fragment: the click listener is registered once the DOM is loaded.
document.addEventListener('DOMContentLoaded', () => {
	const button = document.querySelector('#party-button');
	const clickCount = document.querySelector('#click-count');
	button.addEventListener('click', () => {
		clickCount.textContent = String(Number(clickCount.textContent) + 1);
	});
});
