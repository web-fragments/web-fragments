---
title: 'Web Fragments Troubleshooting'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2026-12-09
---

## Common errors

| Error domain       | Probable cause                                                                          | Link                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| elements errors    | Custom elements are not registered, are registered too late, or two copies are loaded   | <a href="/documentation/elements">Elements registration</a>                                    |
| fragment errors    | Fragment not found. The fragment endpoint is down, or the fragment registration is off. | <a href="/documentation/gateway#requirements-and-conventions">Requirements and conventions</a> |
| JavaScript context | Scripts from a fragment seem to interfere with the application or other fragments       | <a href="/documentation/reframing">Reframing</a>                                               |
| browser history    | Navigation within a fragment does or doesn't update the address bar and history         | <a href="/documentation/location-and-history">Shared Location API and History API</a>          |

## Troubleshooting tips

### Custom elements don't work

**Symptom**: `<web-fragment>` elements stay empty or don't behave as expected.

**Probable cause**: `initializeWebFragments()` wasn't called, or was called too late during the application bootstrap. If the console warns that this copy of web-fragments didn't register its elements because the page already defines them, the application loads two copies of the library and only the first one is used.

**Solution**:

- Call `initializeWebFragments()` as early as possible in the client-side code of the application. Calling it again is harmless.
- Make sure the application bundles a single copy of `web-fragments`.
- See [Elements registration](/documentation/elements) for details.

### Fragment requests aren't routed correctly

**Symptom**: The fragment doesn't render, or its assets (scripts, styles, images) fail to load.

**Probable cause**: The `routes` in the fragment's gateway registration don't match the URLs the fragment uses, or the `endpoint` is wrong or unreachable.

**Solution**:

- Check that `routes.navigations` covers the routable URLs of the fragment.
- Check that the fragment's assets are in [its own directory](/documentation/gateway#a-fragments-own-directory), `/__wf/<fragmentId>/`, with exactly the id that is registered. Assets anywhere else need a pattern in `routes.assets`.
- Check that the `endpoint` points to the fragment's origin and responds.
- See [Requirements and conventions](/documentation/gateway#requirements-and-conventions) for how to configure a fragment.
- Listen for the `error` event on the `<web-fragment>` element: its `error` property tells you why the fragment failed to load. See [Load and error events](/documentation/elements#load-and-error-events).

### The application shows up inside a nested iframe

**Symptom**: A [nested iframe](/documentation/glossary#nested-iframe), an iframe in a fragment's own content, shows the whole application, with the fragment in it, instead of the fragment's own page.

**Probable cause**: The application is open at a plain `http:` address other than `localhost`, such as `http://192.168.1.20:3000`, or in Safari before 16.4. Browsers don't send the `Sec-Fetch-Dest` header there, so the gateway can't tell the nested iframe from a page load, and the nested iframe's url matches the fragment's `routes.navigations`.

**Solution**:

- Serve the application over `https:`, or open it at `localhost`.
- If it's already on `https:`, check that no proxy in front of the gateway removes the `Sec-Fetch-Dest` header.
- Or give the nested iframe a url in [the fragment's own directory](/documentation/gateway#a-fragments-own-directory), `/__wf/<fragmentId>/`.
- See [Serve the application over https](/documentation/gateway#serve-the-application-over-https).

### Navigation doesn't update the address bar or history

**Symptom**: Navigating within a fragment doesn't change the browser's address bar or history, or it does when you don't want it to.

**Probable cause**: Whether a fragment shares the browser location and history depends on whether it's bound or unbound. A `<web-fragment>` with a `src` attribute creates an unbound fragment, which has its own location and history. Without `src`, the fragment is bound and shares them with the application.

**Solution**:

- Remove the `src` attribute to make the fragment bound, or add one to make it unbound.
- See [Shared Location API and History API](/documentation/location-and-history) for details.

### Scripts seem to interfere with the application or other fragments

**Symptom**: A fragment's scripts seem to affect the application, or the other way around.

**Probable cause**: Each fragment's scripts run in their own isolated JavaScript context through reframing, so the interference usually comes from something they share on purpose, such as the DOM, the location and history of a bound fragment, or browser storage.

**Solution**:

- Check whether the fragment is bound, and whether the code relies on state shared through the DOM, the URL or storage.
- Learn more in [Reframing](/documentation/reframing).

### Debugging tips

- Use the browser developer tools to inspect the DOM (the fragment's content is in the `shadowRoot` of its `<web-fragment-host>` element) and the network requests.
- Each fragment's JavaScript context appears as `wf:<fragment-id>` in the developer tools' JavaScript context picker, which lets you run code in the fragment's context.
- Check the console for errors and warnings.
- For issues related to history, see the [History API](https://developer.mozilla.org/en-US/docs/Web/API/History_API) docs on MDN.

---

#### Authors

<ul class="authors">
	<li class="author">
		<a href="https://github.com/anfibiacreativa">anfibiacreativa</a>
	</li>
	<li class="author">
		<a href="https://github.com/igorminar">IgorMinar</a>
	</li>
</ul>
