/** The time left until the shop's last pickup of the day, at midnight UTC. */
export function timeLeft(): string {
	const seconds = 86_400 - (Math.floor(Date.now() / 1000) % 86_400);
	const pad = (value: number) => String(Math.floor(value)).padStart(2, '0');
	return `${pad(seconds / 3600)}:${pad((seconds / 60) % 60)}:${pad(seconds % 60)}`;
}
