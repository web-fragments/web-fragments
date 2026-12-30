---
'web-fragments': patch
---

fix(elements): make `getSelection()` and `document.execCommand()` work in fragments

`window.getSelection()` and `document.getSelection()` returned the selection of the hidden iframe that runs the fragment's scripts, where nothing is ever selected. Rich text editors and "copy to clipboard" buttons depend on it. Now they return what's selected in the fragment, and scripts can change it:

```js
getSelection().selectAllChildren(document.querySelector('#coupon'));
getSelection().toString(); // was "", is now "SAVE10"
document.execCommand('copy'); // was false, is now true
```

A fragment only gets the part of the selection that's in it. While something else is selected, it has no selection, and its commands don't do anything, like in an iframe. Two things are still shared with the rest of the page: the undo history, and settings such as `document.execCommand('defaultParagraphSeparator', false, 'p')`.

In Safari before version 17, a fragment still has no selection, because these versions have no way to tell what is selected in a shadow root.

`document.contains()` now also returns `true` for the elements of the fragment, and `document.hasFocus()` while the fragment has the focus.
