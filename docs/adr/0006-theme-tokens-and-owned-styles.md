# 0006 — Theme tokens only; no Client package imports

- **Status:** Accepted
- **Date:** 2026-10-22

## Context

The panel renders inside the Harness Web page, next to host tabs. A plugin that
looks different reads as a foreign window. The obvious shortcut is to import
`@deepseek-ai/dsh-client-ui-primitives` (or another Client package) for its
buttons, tooltips and chips.

Those packages are not stable for third parties: their APIs change without
notice, a plain-JavaScript plugin gets no type checking, and a throwing import
blanks the whole slot entry (`slot entry crashed in …`). A profile-installed
bundle also cannot depend on them — they exist only inside the Harness
installation, not in the bundle's own dependency tree.

## Decision

- Style exclusively with the documented theme tokens (`--dsw-alias-*`): base
  and layer backgrounds, borders, label colours, brand accent, state colours.
  No literal colours outside the plugin's own `icon.svg`.
- Implement controls locally (`Button`, `Chip`, `ErrorCard`, the player frame)
  with prefixed class names, `:focus-visible` outlines, and `aria` attributes,
  copying the host's spacing and type scale rather than its code.
- Import no Harness Client package. `dsh.client.inject` names are used only to
  order activation.
- Wrap the whole client module so its top-level bindings cannot collide with
  other plugins that are concatenated into one script.
- Register every side effect (stylesheet, tab type, slot bodies) inside
  `ctx.effect()` so unloading the plugin removes it.

## Consequences

- Light and dark themes follow for free, and a renamed token degrades an
  appearance rather than breaking rendering.
- The plugin re-implements small controls it could have imported; that cost is
  accepted in exchange for upgrade stability.
- The player is an `<iframe>` of Bilibili's own document, which deliberately
  does **not** inherit theme tokens; it is treated as media, not chrome.
- Verification must include both themes and a comparable host page; that check
  is listed in the README's dev note as outstanding at the time of writing.
