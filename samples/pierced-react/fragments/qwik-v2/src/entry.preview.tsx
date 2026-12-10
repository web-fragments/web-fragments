/*
 * WHAT IS THIS FILE?
 *
 * It's the bundle entry point for `npm run preview`.
 * That is, serving your app built in production mode.
 */
import { createQwikRouter } from '@qwik.dev/router/middleware/node';
import render from './entry.ssr';

export default createQwikRouter({ render });
