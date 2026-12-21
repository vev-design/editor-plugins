# Vev editor plugins

This repository contains asset-source plugins for the Vev editor.
Each provider directory contains its source, dependencies, and Vev configuration.
The `shared` directory contains request and settings helpers.

## Guides

- [OAuth connections, picker windows, and authenticated images](docs/oauth.md)
- [Asset-source template](asset-source-template/src/asset-source.ts)

The OAuth guide describes the pending platform implementation.
It lists the release requirements before setup instructions.

## Sync routes (Kopla)

Kopla runs these plugins too. It does not search at build time.
It keeps a copy of the customer's catalog and reads it again every hour.
A plugin that Kopla can sync answers more routes:

- `POST /sync/list?cursor=` returns one page of changed assets.
- `POST /sync/ids` returns every asset id in scope, or `null`.
- `POST /sync/verify` checks that the credentials can read the catalog.
- `POST /sync/filters` lists the parts of the catalog a person may choose,
  for example folders and tags. Kopla shows them as checkboxes, so a large
  account can sync a subset.

The Vev editor does not call these routes.
The contract is in [`shared/src/sync.ts`](shared/src/sync.ts).
Cloudinary is the first plugin with these routes.

Put the plugin logic in `src/plugin.ts` and export it as `plugin`.
Do not import `@vev/react` in that file.
Keep `registerVevPlugin` in the entry file, with literal `id` and `type` values.
The Vev CLI reads those two values from the source text.

## Development

Run these commands from the provider directory:

```sh
npm install
vev start
```

The editor lists local plugins while the CLI runs.
For OAuth plugins, follow the guide's local-token instructions.

After local checks, build the plugin:

```sh
vev build
```

When the target environment supports the plugin, deploy it:

```sh
vev deploy
```
