---
'web-fragments': patch
---

fix(elements, gateway): load the nested iframes of a pierced fragment after the scripts above them

In a pierced fragment, a nested iframe (an `<iframe>` in the fragment's own html) could load before the fragment's scripts ran. The scripts then missed the messages that it sent while it was loading:

```html
<script>
	window.addEventListener('message', (event) => {
		if (event.data === 'ready') showPaymentForm(); // sometimes never called
	});
</script>
<iframe src="https://payments.example.com/form"></iframe>
```

Like in a document, a nested iframe now loads once the scripts above it have run, except for scripts with `async`, `defer` or `type="module"`, which it doesn't wait for. This applies to `src` and `srcdoc`. Nested iframes above the first such script load right away, as before.

The gateway sends the `src`, `srcdoc` and `onload` of these iframes as `data-inert-src`, `data-inert-srcdoc` and `data-inert-onload`, and `<web-fragment>` puts them back. So the host page and the gateway need the same version of `web-fragments`: with an older version in the page, for example while a deployment rolls out, these iframes stay empty.

The `load` event of the fragment's window, and of `<web-fragment>`, now waits for these iframes too, for up to 10 seconds. It doesn't wait for iframes with `loading="lazy"`.
