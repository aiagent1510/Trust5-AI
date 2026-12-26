# Trust5 AI website widget

A small drop-in widget for trustfive.co.uk. It gives visitors a clear choice
before they start:

1. **Use it free — do it yourself.** Runs in their own browser with their own
   free AI key, or a keyless model. They pay nothing to Trust5.
2. **Trust5 Managed AI — done for you.** No keys to manage. They sign in to a
   Trust5 plan and the AI just works, with managed usage included.

The widget is one script with no dependencies and no build step. It adds its
own styles, so the host page needs no stylesheet.

## Install

Paste this before the closing `</body>` tag on the page:

```html
<script>
  window.Trust5AIWidgetConfig = {
    proUrl: "https://trustfive.co.uk/app",
    installUrl: "https://trustfive.co.uk/trust5-ai"
  };
</script>
<script src="/trust5-widget/trust5-ai-widget.js"></script>
```

Copy `trust5-widget/trust5-ai-widget.js` to that path on the site.

## Options

Set these in `window.Trust5AIWidgetConfig`:

| Option | Default | What it does |
| --- | --- | --- |
| `proUrl` | `https://trustfive.co.uk/app` | Where "See Trust5 plans" goes. Point this at the real sign-in or checkout URL when it is live. |
| `installUrl` | `https://trustfive.co.uk/trust5-ai` | Where "Start free" goes when `freeUrl` is empty. Point this at the extension page or free setup page. |
| `freeUrl` | empty | Optional separate link for "Start free". Falls back to `installUrl`. |
| `position` | `"right"` | `"right"` or `"left"` for the corner. |
| `brandName` | `"Trust5 AI"` | Text on the floating button. |
| `title` | `"Trust5 AI Assistant"` | Heading in the panel. |

## Script API

`window.Trust5AIWidget` has `open()`, `close()`, `toggle()` and `version`.
Press `Esc`, click the close button, or click outside to close the panel.

## Test it

Open `trustfive-widget/demo.html` in a browser. No server is needed.

## Elements

- `#tfai-launcher` — floating button
- `#tfai-panel` — choice panel
- `#tfai-close` — close button
- `#tfai-choice-free` and `#tfai-free-link` — free option
- `#tfai-choice-pro` and `#tfai-pro-link` — managed option

## Limits

The widget is the front door only. It does not run AI by itself. Free mode
opens the Trust5 extension setup. Managed mode opens the Trust5 site, where
sign-in and billing live. The default links are placeholders until the real
pages exist. `node --check` passed, and a headless Chromium test of
`demo.html` opened and closed the panel (button, Esc, outside click), checked
the two link targets and saw no page errors. It was not tested on a live
trustfive.co.uk page.
