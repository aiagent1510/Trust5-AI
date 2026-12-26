# TrustFive brand assets

Colours and font taken from trustfive.co.uk. Use `tokens.css` in new Trust5
surfaces, the desktop app, the setup prompt and extension panels.

```css
:root {
  --tf-green: #087c46;        /* primary */
  --tf-green-accent: #087545; /* buttons / icons */
  --tf-green-hover: #066236;
  --tf-dark: #123c2b;         /* body text */
  --tf-muted: #60756a;
  --tf-border: #dae9df;
  --tf-bg: #f5faf7;
  --tf-white: #fff;
  --tf-soft: #e8f4ed;         /* secondary hover */
  --tf-hero-1: #e9f7ef;
  --tf-hero-2: #d6f1e2;
}
```

Font: Arial, Helvetica, sans-serif.

The Trust5 Desktop app (`platform/desktop/style.css`) uses these tokens. The
NSIS installer already installs per-user and names Trust5 and trustfive.co.uk;
the Windows installer header bitmap is not generated in this repository.
