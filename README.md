# oc-catalog-matcher

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/Sn0wo2/oc-catalog-matcher)

> Stop hand-writing OpenCode2 model metadata

---

# Installation

Find your OpenCode2 config at ~/.config/opencode.jsonc

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  // ...
  "plugins": [
    // ...
    "github:Sn0wo2/oc-catalog-matcher",
  ],
}
```

Nothing else to configure. Every `providers.<providerID>.models.<key>` you configured is matched against the catalog on its own, using the same documents OpenCode loads: the global config, each directory from the project root down to where you started, and their `.opencode/` folders.

## Pinning a catalog target

When the automatic match picks the wrong entry, pin it in the plugin entry's `options` instead of editing model config:

```jsonc
{
  "plugins": [
    {
      "package": "github:Sn0wo2/oc-catalog-matcher",
      "options": {
        "providers": { "openrouter": "zai" },
        "models": { "zai/glm-4.7-air": "glm-4.6" },
      },
    },
  ],
}
```

`providers` maps a configured provider ID to a catalog provider ID; `models` maps `providerID/configKey` to a catalog model ID. Both also accept `{ "cataID": "..." }` objects.
