/**
 * The servers of the fragments, the variables that the hosts' gateways read their URLs from, and a page of each fragment
 * with a text that its html contains, to check that the right server answers at that URL.
 */
export const fragmentServers = [
	{
		filter: 'pierced-react___react-router-fragment',
		command: 'preview',
		urlVariable: 'REACT_ROUTER_ENDPOINT',
		page: '/rr-page',
		text: 'React Router',
	},
	{
		filter: 'pierced-react___qwik-v1-fragment',
		command: 'serve',
		urlVariable: 'QWIK_V1_ENDPOINT',
		page: '/qwik-v1-page',
		text: 'Qwik Counter',
	},
	{
		filter: 'pierced-react___qwik-v2-fragment',
		command: 'serve',
		urlVariable: 'QWIK_V2_ENDPOINT',
		page: '/qwik-v2-page',
		text: 'Qwik 2 Counter',
	},
	{
		filter: 'angular___angular-v21-fragment',
		command: 'start',
		urlVariable: 'ANGULAR_V21_ENDPOINT',
		page: '/angular-v21-page',
		text: 'Angular 21 Counter',
	},
	{
		filter: 'angular___angular-v20-fragment',
		command: 'start',
		urlVariable: 'ANGULAR_V20_ENDPOINT',
		page: '/angular-v20-page',
		// this fragment renders in the browser only
		text: 'angular-v20',
	},
	{
		filter: 'live-chat___chat-fragment',
		command: 'serve',
		urlVariable: 'CHAT_ENDPOINT',
		page: '/',
		text: 'Your message',
	},
];
