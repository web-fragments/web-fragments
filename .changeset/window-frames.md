---
'web-fragments': patch
---

fix(elements): make the iframes of a fragment available in `window.frames`

Scripts in a fragment can now find the iframes of the fragment by index and by name, and `window.length` counts them, as on any page:

```html
<iframe name="map" src="https://maps.example.com"></iframe>
<script>
	window.length; // 1, was 0
	frames[0].postMessage('zoom in', 'https://maps.example.com'); // frames[0] was undefined
	frames.map === frames[0]; // true
</script>
```

This works without `exportNamedIframes`. You still need that option for iframes that look themselves up in their `parent`, like those of Stripe.js.
