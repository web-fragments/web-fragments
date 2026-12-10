import type { RouteConfig } from '@react-router/dev/routes';
import { flatRoutes } from '@react-router/fs-routes';

// keeps Remix's file-based route conventions (app/routes/remix-page_.details.tsx and so on)
export default flatRoutes() satisfies RouteConfig;
