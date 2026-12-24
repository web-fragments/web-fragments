import type { CaseGroup } from '../types';
import { callbacksAndEvents } from './callbacks-and-events';
import { documentWrite, svgAndXml } from './document-write-and-svg';
import { domInsertion } from './dom-insertion';
import { dynamicScripts } from './dynamic-scripts';
import {
	bodyHandlers,
	codeInStrings,
	dynamicImports,
	handlerPolicies,
	handlersAndStrings,
	javascriptUrls,
} from './handlers-and-strings';
import { htmlInParts } from './html-in-parts';
import { parserInserted } from './parser-inserted';
import { policiesAndFetching } from './policies-and-fetching';
import { popularCode } from './popular-code';
import { workersWasmFrames } from './workers-wasm-frames';

export const groups: CaseGroup[] = [
	parserInserted,
	htmlInParts,
	dynamicScripts,
	domInsertion,
	documentWrite,
	svgAndXml,
	handlersAndStrings,
	bodyHandlers,
	javascriptUrls,
	codeInStrings,
	dynamicImports,
	handlerPolicies,
	callbacksAndEvents,
	workersWasmFrames,
	policiesAndFetching,
	popularCode,
];
