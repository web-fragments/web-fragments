---
'web-fragments': patch
---

fix(gateway): keep a fragment with ambiguous html from cutting off the page

The gateway can't rewrite html such as `<title>` in a `<select>`, because it can't tell how a browser reads what follows:

```html
<select>
	<title>Pick one</title>
</select>
```

One fragment with such html cut off the app's whole page at that point, and failed to load at all during a navigation within the app. Now the fragment ends right before that tag, and the rest of the page is sent as usual, as long as the `<select>` has an end tag. The gateway logs an error that names the fragment and the tag, so that you can find and fix the html.
