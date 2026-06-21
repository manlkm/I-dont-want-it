# I Don't Want It

A Chrome extension that lets you selectively hide DOM elements on any webpage — like Safari's Distraction Control for Chrome. Hidden elements persist across page reloads, scoped per website.

## How to use

1. Click the extension icon in the Chrome toolbar
2. Click **Hide Element** — the page enters selection mode (crosshair cursor)
3. Click any element on the page to queue it for removal (solid red outline)
4. Click an already-selected element again to deselect it
5. Click the green **✓** button in the top-right corner to hide all queued elements
6. Press **Escape** to cancel without hiding anything

Hidden elements stay hidden whenever you revisit that website. Click **Return to Default** in the popup to restore everything on the current site.

## Manual installation

### Method 1: Drag the zip (recommended)

1. Download `i-dont-want-it.zip` from the latest release
2. Go to `chrome://extensions/` in Chrome
3. Enable **Developer mode** (toggle in the top-right corner)
4. Drag `i-dont-want-it.zip` onto the page

### Method 2: Load unpacked

1. Clone or download this repository
2. Go to `chrome://extensions/` in Chrome
3. Enable **Developer mode**
4. Click **Load unpacked**
5. Select the project folder

### Method 3: Build from source

```
uv run package.py
```

Then drag the generated `i-dont-want-it.zip` onto `chrome://extensions/`.

## Technical notes

- Built with Manifest V3 and vanilla JavaScript — no frameworks, no build step
- CSS selectors are generated using a three-tier strategy: ID → class combination → nth-child path (works on React/Vue apps with hashed class names)
- Storage is keyed by hostname, so hiding a sidebar on one site won't affect another

---
developed by [Bicoder](https://github.com/bicoder)
[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/blacksun01)