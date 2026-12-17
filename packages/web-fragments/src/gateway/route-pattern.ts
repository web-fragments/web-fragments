/** Documents the patterns that require special care, and how to write them. */
export const ROUTE_PATTERN_DOCS = 'https://web-fragments.dev/documentation/gateway#route-patterns';

interface Problem {
	message: string;
	/** The pattern with the problem fixed, if there's an obvious fix. It may have another problem. */
	fix?: string;
}

/**
 * Throws if a pattern has to be written differently for URLPattern to match it safely. Mostly that's if a request path
 * can make it take very long, because the pattern's groups can split the same text in many ways, which a DoS attack could
 * use. See CVE-2024-45296 in path-to-regexp.
 *
 * Of custom regular expressions, it only checks that they don't match the text between them and another parameter.
 *
 * @throws TypeError that says how to write the pattern, if there's an obvious way
 */
export function assertSafePattern(pattern: string): void {
	const problem = findProblem(pattern);
	if (!problem) return;

	// each fix solves one problem, for example one of several parameters with the same name
	let fix = problem.fix;
	for (let next = fix && findProblem(fix); next; next = fix && findProblem(fix)) fix = next.fix;
	throw new TypeError(problem.message + (fix ? `. Write it as \`${fix}\` instead` : ''));
}

function findProblem(pattern: string): Problem | undefined {
	// an escaped character, a group (`:name`, `:name(regex)`, `(regex)`), or any other character
	const tokens: string[] =
		pattern.match(/\\.|:[\p{ID_Start}$_][\p{ID_Continue}$]*(?:\((?:\\.|[^\\)])*\))?|\((?:\\.|[^\\)])*\)|./gsu) ?? [];
	const replaceToken = (index: number, replacement: string) => tokens.with(index, replacement).join('');

	const names = new Set<string>();
	let multiSegmentGroups = 0;
	let openBrace = -1;

	// The path segment so far: the first group that can match the text after it, the last group, and the text after that
	interface Segment {
		looseGroup?: number;
		lastGroup?: number;
		text: string;
	}
	let segment: Segment = { text: '' };
	let segmentBeforeBrace = segment;

	for (const [i, token] of tokens.entries()) {
		const isGroup = /^[:(]./.test(token);
		const isModifier = /^[*+]$/.test(token) && /^([:(].|\})/.test(tokens[i - 1] ?? '');
		const isWildcard = (token === '*' && !isModifier) || (isGroup && token.endsWith('(.*)'));
		const isRepeated = (isGroup || isWildcard || token === '}') && /^[*+]$/.test(tokens[i + 1] ?? '');

		if (isRepeated) {
			const [first, ...rest] = token === '}' ? tokens.slice(openBrace + 1, i) : tokens.slice(Math.max(i - 1, 0), i + 1);
			if (first !== '/' || rest.some((part) => part === '*' || /^[:(].*\)$/.test(part))) {
				return {
					message:
						'only whole path segments without a regular expression can be repeated with `*` or `+`, like in `/foo/:name*`',
				};
			}
		}
		if ((isWildcard || isRepeated) && ++multiSegmentGroups > 1) {
			return {
				message:
					'only one part can match several path segments (`:name*`, `:name+`, `{/foo}*`, `*`, `(.*)`), use one regular expression for all of them',
			};
		}

		if (isGroup || isWildcard) {
			const [, name, extra] = /^:(\w*)([^(]*)/.exec(token) ?? [];
			if (extra) {
				// URLPattern allows more characters in names than path-to-regexp, and would match more paths
				const fix = replaceToken(
					i,
					token.replace(extra, () => `\\${extra}`),
				);
				return {
					message: `\`:${name}${extra}\` isn't only a parameter name, so what follows the name has to be escaped`,
					fix,
				};
			}
			if (name && names.has(name)) {
				let suffix = 2;
				while (names.has(name + suffix) || pattern.includes(`:${name}${suffix}`)) suffix++;
				const renamed = token.replace(name, name + suffix);
				return { message: `the parameter name \`${name}\` is used twice`, fix: replaceToken(i, renamed) };
			}
			if (name) names.add(name);

			// URLPattern would drop the dots
			if (/(^|[/{}])\.\.?[{}]?$/.test(tokens.slice(0, i).join(''))) {
				return {
					message: `there can't be just dots before \`${token}\` in a path segment, move them into its regular expression, like in \`/:name(\\.[^\\/]+)\``,
				};
			}

			const { lastGroup, text } = segment;
			let { looseGroup } = segment;
			if (lastGroup !== undefined) {
				if (!text) {
					return {
						message: `there must be text between \`${tokens[lastGroup]}\` and \`${token}\`, or use one parameter for both`,
					};
				}
				// The text between two groups has to separate them at its first occurrence, which the group before it can't match,
				// or at its last one. But once it's the last one, what follows can only be matched from the end as well.
				if (looseGroup === undefined && canMatch(tokens[lastGroup], text)) looseGroup = lastGroup;
				if (looseGroup !== undefined && canMatch(token, text)) {
					const name = /^:\w+$/;
					const group = name.test(tokens[looseGroup]) ? looseGroup : i;
					const excluded = firstChar(group === i ? text : tokens.slice(group + 1).find((part) => part !== '{')!);
					const regex = `([^\\/${excluded.replace(/[-\\^[\](){}|]/, '\\$&')}]+)`;
					return {
						message: `\`${tokens[looseGroup]}\` and \`${token}\` share a path segment, so one of them needs a regular expression that excludes the text between them`,
						fix: name.test(tokens[group]) ? replaceToken(group, tokens[group] + regex) : undefined,
					};
				}
			}
			segment = { looseGroup, lastGroup: i, text: '' };
		} else if (token === '{') {
			openBrace = i;
			segmentBeforeBrace = segment;
		} else if (token === '}') {
			openBrace = -1;
			// What's in the braces may be missing, so it doesn't separate what's before and after them
			if (tokens[i + 1] === '*' && segmentBeforeBrace.lastGroup !== undefined) segment = segmentBeforeBrace;
		} else if (token === '/') {
			segment = { text: '' };
		} else if (!isModifier) {
			segment = { ...segment, text: segment.text + token };
		}
	}
	return undefined;
}

/** The first character of a pattern's text, as it appears in the pathname of a URL. */
const firstChar = (text: string) => encodeURI(text.replace(/^\\/, ''))[0];

/** Whether a group can match the text next to it, or rather its first character. */
function canMatch(group: string, text: string): boolean {
	const regex = /\((.*)\)$/s.exec(group)?.[1];
	if (!regex) return true;
	const char = firstChar(text);
	try {
		return [char, char.repeat(8)].some((value) => new RegExp(`^(?:${regex})$`, 'i').test(value));
	} catch {
		return false; // it's invalid, which URLPattern throws an error for
	}
}

/**
 * Returns literal text that all pathnames matched by a pattern start with, in lower case, for example `/foo` for
 * `/foo/:_*`. It may be shorter than it could be, or empty.
 */
export function getLiteralPrefix(pattern: string): string {
	// URLPattern resolves `.` and `..` segments
	if (/\/(\.|%2e){1,2}(\/|$)/i.test(pattern)) return '';
	const [text] = /^(?:[\w~.-]|\/(?!\.))*/.exec(pattern)!;
	// the slash before a group is a part of it, so it's optional if the group is
	return (text === pattern ? text : text.replace(/\/$/, '')).toLowerCase();
}

/**
 * Returns a pathname in lower case, to compare with literal prefixes, or undefined if it isn't normalized (for example
 * because it has `..` segments or unencoded characters), in which case URLPattern would match another pathname.
 */
export function toComparablePathname(pathname: string): string | undefined {
	const isNormalized =
		URL.canParse(pathname, 'http://localhost') && new URL(pathname, 'http://localhost').pathname === pathname;
	return isNormalized ? pathname.toLowerCase() : undefined;
}

/** Prepares a request's pathname, or the value of one of its search params, for `URLPattern.test({ pathname })`. */
export function toURLPatternInput(value: string): string {
	// URLPattern would drop a `?` or `#` in the value of a search param, and what follows it
	const pathname = value.replaceAll('?', '%3F').replaceAll('#', '%23');
	// The polyfill takes what follows a leading `//` for a host. `/.` goes away when the pathname is normalized.
	return pathname.startsWith('//') ? `/.${pathname}` : pathname;
}
