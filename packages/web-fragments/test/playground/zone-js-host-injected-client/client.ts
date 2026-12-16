import { initializeWebFragments } from 'web-fragments';

// The spec bundles this file and injects it into the host page
(window as unknown as { zoneLoadedBeforeClient: boolean }).zoneLoadedBeforeClient = 'Zone' in window;
initializeWebFragments();
