---
'web-fragments': patch
---

fix(gateway): show fragments whose html leaves out `</head>` or other optional tags

Html documents may leave out the `<html>`, `<head>`, `</head>` and `<body>` tags. Browsers add the missing elements themselves, but they couldn't do that for a fragment. Without `</head>`, the body ended up in the head, and the fragment was invisible: `<!doctype html><head><title>Cart</title><body><p>Your cart is empty</p>`

Now the gateway adds the missing tags. This also makes `document.head` and `document.body` what a fragment's scripts expect:

```html
<!doctype html>
<title>Cart</title>
<script>
	document.head.append(document.createElement('style')); // was appended to the <title>
</script>
<p>Your cart is empty</p>
```

It does so for html that starts with a doctype, `<html>`, `<head>` or `<body>`. If a fragment endpoint returns only a part of a document, such as `<p>Your cart is empty</p>`, nothing changes. A document with a `<head>` tag still needs `</head>` or `<body>`.
