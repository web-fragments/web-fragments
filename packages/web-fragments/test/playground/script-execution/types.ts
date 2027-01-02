export type Browser = 'chromium' | 'firefox' | 'webkit';
/** WebKit on Linux, which CI uses, lacks some features that it has on macOS. */
export type Platform = Browser | 'webkit on linux';

/**
 * How a page of the matrix is loaded:
 * - standalone: on its own, without Web Fragments, which shows what the browser does natively
 * - pierced: as a fragment whose html is part of the app shell's html
 * - fetched: as a fragment whose html is fetched and streamed in by `<web-fragment>`
 */
export type Mode = 'standalone' | 'pierced' | 'fetched';
export type FragmentMode = Exclude<Mode, 'standalone'>;

/** The servers that serve the pages in each mode. */
export type Origins = Record<Mode, string>;

/**
 * The entries that a page logs, in order. An inner array holds entries whose order the platform leaves open.
 */
export type ExpectedLog = (string | string[])[];

export type CaseFile = {
	body: string | Uint8Array;
	/** how long the server waits before it responds, in ms */
	delay?: number;
	status?: number;
	headers?: Record<string, string>;
};

export type CaseRequest = { headers: Record<string, string | string[] | undefined>; url: URL };

/**
 * One way of loading or running a script. The page logs what happens with the global `log(...)`, which also records the
 * realm that called it. An entry logged in the app shell's realm shows up as `HOST:<entry>`, and one logged in a frame of
 * the page's own as `child:<entry>`.
 */
export type ScriptCase = {
	/** unique, in kebab-case; part of the page's URL: /script-execution/<id>/ */
	id: string;
	/** what the case covers, as a short sentence for people who know the platform */
	title: string;
	/** link to the section of the specification that defines the behavior */
	spec: string;
	/**
	 * the page, sent as is, except for two marks. At `<!--flush-->` the server sends what it has, and waits 50ms before the
	 * rest. At `<!--wait-for:name-->` it waits until the page has fetched `name`, for up to a second. In the rest,
	 * `{{waited}}` stands for "in time" or "too late".
	 */
	html: string;
	/**
	 * Other files of the page, by name relative to the page. In the page and its text files, `{{cross-origin}}` stands for
	 * another origin that serves the same files.
	 */
	files?: Record<string, string | CaseFile | ((request: CaseRequest) => CaseFile)>;
	/** headers of the page's response. Policies also need `fragmentRealmHeaders`. */
	headers?: Record<string, string>;
	/** headers of the fragment realm's document (`fragmentRealmHeaders` in the gateway's fragment config) */
	fragmentRealmHeaders?: Record<string, string>;
	/** `nestedIframeLoadTimeout` in the gateway's fragment config, in ms */
	nestedIframeLoadTimeout?: number;
	expected: ExpectedLog;
	/** browsers that behave differently from `expected` on their own, or don't support the feature ('unsupported') */
	native?: Partial<Record<Platform, ExpectedLog | 'unsupported'>>;
	/** how long the log must stay unchanged after the page loaded before it's compared, in ms */
	settle?: number;
	/** How long an expected log entry may take after everything else, in ms. Only a run that still misses one waits so long. */
	maxDelay?: number;
};

/** A way of loading or running a script that the matrix can't test, listed so that the documentation covers it. */
export type UntestedCase = { id: string; title: string; spec: string; reason: string; prediction: string };

export type CaseGroup = { group: string; cases: ScriptCase[]; untested?: UntestedCase[] };
