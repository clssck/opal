# Opal

Opal is a community plugin for Obsidian. Query notes, plan tasks, calculate table formulas and draw diagrams without leaving your vault. [Opal Web](https://opal.kulcsly.uk/) is a separate browser editor for the same files. You don't need a web account or a running server to use the plugin.

## Install in Obsidian

Use Obsidian 1.8.7 or later. Back up your vault before trying a development build.

**Upgrading from 0.2.0:** Close Obsidian and check that `.obsidian/plugins/opal/manifest.json` names Opal by clssck, not Operation Vault. Rename only that Opal folder to `opal-tools` if the destination does not exist. Keep `data.json` to preserve settings, then replace the three plugin files and re-enable Opal.

1. Download `manifest.json`, `main.js` and `styles.css` from the [latest release](https://github.com/clssck/opal/releases/latest), or build them below.
2. Close Obsidian and place the three files directly inside `.obsidian/plugins/opal-tools/` in your vault.
3. Reopen the vault and enable **Opal** under **Settings → Community plugins**. Choose the tools you want in **Settings → Opal**.

## Try a task query

Paste this into a Markdown note, then switch to Reading view:

````markdown
- [ ] Collect samples

```opal-tasks
not done
description includes Collect samples
```
````

Check the task in the results. Opal marks the original line complete, so it leaves the open-task list. To draw a board, run **Opal: Create canvas** from the command palette. Boards use `.opalcanvas`, not Obsidian's native `.canvas` format.

Use `opal-dataview` and `opal-tasks` to select Opal explicitly alongside Dataview or Tasks. The supported query languages are subsets; Opal doesn't run DataviewJS. See the [feature catalog](FEATURES.md) for formulas, templates, diagrams, shortcuts and differences between the plugin and Web.

## Vault access and privacy

- Opal lists the files in your vault to build its index, find canvases, manage folders and update Waypoint indexes. It reads vault files to index notes and suggest words. It caches metadata and suggestions in IndexedDB on this device. **Settings → Opal → Clear local index** clears this vault's cache.
- Task edits change the source Markdown. Templates and Waypoint indexes can update files automatically when enabled. Shared preferences live in `opal-preferences.json` at the vault root and can sync with the vault.
- Opal writes to the clipboard when you copy or cut on a canvas or use a copy command. It reads clipboard content only when you paste into a canvas or diagram, and doesn't check the clipboard in the background.
- For compatibility, Opal checks whether Dataview, Tasks and Waypoint are enabled, reads Waypoint's `data.json` for its marker, and can read file bookmarks for `file.starred`. These integrations use internal Obsidian interfaces and may change between versions.
- The plugin doesn't send notes to Opal Web or collect telemetry. Mobile behavior hasn't been verified. Report problems with a minimal example in [Issues](https://github.com/clssck/opal/issues), not a copy of your vault.

## Build from source

From the repository root with Bun 1.5.0 and Node.js 24:

```sh
bun install --frozen-lockfile
bun run build:obsidian
```

Copy the contents of `apps/obsidian/dist/` into the plugin directory above. For a test with a disposable vault, follow the [manual test guide](MANUAL_TEST.md).

### Plugin releases

The [development branch](https://github.com/clssck/opal/tree/main) builds both Web and the plugin. Plugin snapshots contain the plugin workspace, shared packages, tests, assets and licenses, not the standalone Web app or its tooling. `SOURCE_REVISION` in a snapshot identifies the full source commit.

From the development branch, run `bun run package:obsidian <new-directory>` to export committed sources. Commit that snapshot on a separate `review/opal-plugin-*` branch for a directory preview. Don't merge the snapshot back into `main`.

For release, tag the reviewed snapshot with the manifest version (e.g. `1.2.3`, without `v`) and push the tag. After the tag's **Plugin** workflow passes, download its `opal-obsidian` artifact. Verify `main.js`, `styles.css` and `manifest.json` with `gh attestation verify <file> --repo clssck/opal --source-ref refs/tags/<version>` and publish those exact files.

## License and credits

Opal's original code is [MIT licensed](LICENSE). Third-party code, fonts, icons and trademarks retain their own terms. Opal is independent of Obsidian and the projects and vendors represented in diagrams.

- The query engine adapts parts of Michael Brenan's [Dataview](https://github.com/blacksmithgu/obsidian-dataview) under the [MIT license](packages/core/src/dataview/vendor/LICENSE.txt). See the [source and changes](packages/core/src/dataview/vendor/SOURCE.txt).
- Table formulas use [Advanced Tables](https://github.com/tgrosinger/md-advanced-tables). The plugin bundle includes `table-licenses.txt` and the [Excalifont license](packages/canvas/render/fonts/OFL.txt).
- See the [icon pack terms](assets/packs/LICENSES.md), [Apache 2.0](licenses/Apache-2.0.txt), [Lucide and Feather licenses](licenses/Lucide.txt), and the [web icon themes](https://github.com/clssck/opal/tree/main/apps/web/src/icons/themes) for asset credits and restrictions.
