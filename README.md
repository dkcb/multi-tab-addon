# multi-tab-addon (TabForest)

A Firefox WebExtension (prototype) that organizes tabs into nested, recursive
tab-groups and lets you switch whole workspaces instantly.

## Concept

- Everything starts as normal tabs — no extra UI.
- Drop one tab onto another to **group** them. The group consumes a single tab
  in the native strip; selecting it surfaces its contents.
- Grouping tabs *inside* a group spawns a **deeper row**, recursively
  (browser-in-browser). Each open level is one row in an overlay bar injected at
  the top of pages.
- Hidden levels stay fully alive (via `tabs.hide()`/`show()`), so switching back
  restores scroll, form state and focus exactly as left.
- Ergonomic controls: `⬆ reduce` (close deepest row), `fold/unfold` all rows,
  and `▲ ▼` to scroll the displayed row window when rows exceed the view.

## Install (temporary)

1. `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…**
2. Select `manifest.json`.

Firefox 139+ required (for the `tabGroups` API). Tested on 152.

## Optional: single-row chrome

`userChrome.css` merges the address bar into the tab-strip row. Enable
`toolkit.legacyUserProfileCustomizations.stylesheets = true` and copy the file
to `<profile>/chrome/userChrome.css`.

## Layout

| path | purpose |
|------|---------|
| `manifest.json` | extension manifest (MV2) |
| `background.js` | tree/group model, show-hide switching, persistence |
| `bar/` | injected recursive row bar (content script) |
| `folder/` | folder-tab page (per-group inner strip) |
| `sidebar/` | optional sidebar / toolbar-popup tree view |
| `userChrome.css` | optional compact-address-bar chrome tweak |

Prototype — not production hardened.
