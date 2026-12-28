# Opal feature catalog

**Opal Web** opens a vault directly in a browser. **Opal for Obsidian** adds tools to Obsidian’s existing editor and workspace. You can use the same notes in both. Web does not run your Obsidian plugins, and installing Opal does not replace Obsidian’s interface.

## What Opal adds in both apps

Each module starts enabled. Switch modules independently in Web Settings or Obsidian → Settings → Opal. Some commands require an active Markdown editor, table, folder or board.

| Module                   | What you can do                                                                                                                                                                                                                                                | Boundaries and host differences                                                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Canvas                   | Create and open architecture boards. Draw freehand, connect shapes, add icons, text and Mermaid diagrams, embed or link notes, style objects and save a copy. Export SVG, PNG or PDF.                                                                          | Use `.opalcanvas`, not Obsidian Canvas’s `.canvas`. Export requires a nonempty board without missing or external images. Web downloads exports; the plugin saves them as vault attachments.            |
| Diagrams                 | Render Mermaid source with Pele in notes.                                                                                                                                                                                                                      | Use `opal-mermaid` for Pele in both apps. Web also uses Pele for `mermaid`; Obsidian renders that fence itself. Pele rejects unknown diagram types and keeps diagram links and remote images inactive. |
| Editing Toolbar          | Focus the toolbar by command; apply headings, inline formatting, links, lists, checkboxes, quotes and tables.                                                                                                                                                  | Edits Markdown, not a separate rich-text format.                                                                                                                                                       |
| Advanced Tables          | Insert and format pipe tables, navigate with Tab and Enter, add, move or delete rows and columns, align and sort columns, calculate `TBLFM` formulas and export CSV.                                                                                           | In Obsidian use **Table: Switch to source mode** for raw table operations; Live Preview owns its cell widgets. Formulas require a rectangular table and valid cell ranges.                             |
| Dataview                 | Insert a query, evaluate inline expressions, or display `TABLE`, `LIST`, `TASK` and `CALENDAR` results. Filter, sort, limit, flatten and group data; interact with task results.                                                                               | A DQL subset, not the community plugin runtime. Opal does not execute note JavaScript or DataviewJS. See `file.starred` below.                                                                         |
| Tasks & Calendar         | Open the dashboard, edit tasks in their source notes, change status, save filters, reschedule recurring work and view a calendar with agenda. Filter all tasks by Today, Overdue, Upcoming, Unplanned or Completed. Render task queries in notes.              | Reminders run while the vault is open. Query and recurrence syntax are subsets: `every weekday` works; `every week for 5 times` does not.                                                              |
| Folder Notes & Templates | Open or create folder notes, create project folders and dashboards, create notes from templates or insert a template, choose a library and assign rules for new notes. Maintain Waypoint indexes automatically, update the current note or rebuild membership. | Templates support dates, times, paths, selections and prompts, not arbitrary scripts. Unknown placeholders stay literal.                                                                               |
| Table of contents        | Insert or regenerate a linked outline, or display a `toc` block.                                                                                                                                                                                               | Uses Markdown `#` headings and nesting; ignores headings in frontmatter and fenced code. Unlike a sidebar outline, an inserted list travels with the note.                                             |

### Shortcuts shared by both apps

- **Focus** shows Today, Upcoming, Overdue and Unplanned tasks. Choose a group, open a source line or complete a task without leaving the note. In Web, the right sidebar starts collapsed. Open it with **Ctrl/⌘+Shift+B** to see **Focus → Today**. Web remembers whether you leave the panel docked for each vault. In Obsidian, enable Tasks & Calendar first, then use the target ribbon button or **Open Focus** command.
- **Edit task at cursor** and **Toggle task status at cursor** work on a task line in Source or Live Preview, not inside a code example. Toggle follows the configured status cycle.
- **Open or create the current folder note** uses the folder’s namesake note, then `index.md` if present. At the vault root it uses `index.md`.

### Writing and settings outside the module switches

- **Word completion:** choose the whole vault (default), current note or off. Vault suggestions learn locally from surrounding words. Use Ctrl+Space after a space for next-word suggestions.
- **Snippets:** choose a vault-relative `.yaml` or `.yml` file (default `snippets.yaml`). In either app, use **Settings → Writing → Snippets file → Edit** to create or edit and validate the file. Web also offers **Open snippets file** for direct YAML editing. Tab or Enter expands a trigger. Leave the path blank to disable expansion.
- **Boards in notes (Obsidian):** write `![[Plan.opalcanvas]]` to show a board as a picture, or `![[Plan.opalcanvas|400]]` to set its width. Click the picture to open the board. It updates when the board changes.
- **Excalidraw drawings (Obsidian):** right-click a drawing and choose **Convert to Opal canvas**, or run the command with the drawing open. Opal creates an editable `.opalcanvas` copy beside it and leaves the original unchanged. It reads `.excalidraw` files and notes saved by the Excalidraw plugin. Images stored elsewhere in the vault aren't copied.
- **Portable preferences:** explicitly save or load `opal-preferences.json` at the vault root. Loading replaces task statuses, saved filters and template settings, including the library and folder rules. Load only a trusted file: rules affect new notes. Module switches, writing preferences, appearance and workspace state are not part of this transfer.

## Web workspace versus Obsidian itself

These Web tools substitute for host features. They are **not missing Opal plugin commands**. [Obsidian core plugins](https://obsidian.md/help/plugins) ship with Obsidian but can be disabled; community plugins are separate installs.

| Workflow          | Opal Web                                                                                                                                                         | Obsidian without Opal                                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Files and editing | Browse, create, rename and delete notes and folders; save files; cycle source, live preview and reading views. Follow wikilinks, view callouts, math and images. | Built-in Markdown editor, Live Preview, Reading view and links; core File explorer.                                          |
| Navigation        | Command palette, quick switcher for notes and boards, vault search, graph, today’s daily note.                                                                   | Core Command palette, Quick switcher, Search, Graph view and Daily notes. Their settings and shortcuts belong to Obsidian.   |
| Context           | Toggle sidebars; inspect links, outline, tags and properties.                                                                                                    | Core Backlinks, Outgoing links, Outline, Tags view and Properties view.                                                      |
| Workspace         | Split horizontally or vertically, close panes, switch, close and reopen tabs.                                                                                    | Built-in panes and tabs; optional core Workspaces for saved layouts.                                                         |
| Publishing a copy | Export a note as paginated or continuous-scroll PDF from the explorer.                                                                                           | Obsidian desktop provides its own PDF export, not Opal’s browser exporter.                                                   |
| Related tools     | Use the Opal modules above.                                                                                                                                      | Core Canvas and Templates are separate tools. Community Dataview and Tasks are optional, not dependencies of Opal’s modules. |

## Where the apps differ

**Web-specific workflows**

- Grant local folder read/write access in a supported browser such as Chrome or Edge. Reopen or change vaults, or forget saved access and clear local caches without deleting vault files. Open or reset the separate browser-storage demo without changing a real vault.
- Resolve an external change with **Keep mine** or **Use disk**. For a recovered draft with a different disk version, compare both, pick one or merge manually. Web requests a browser warning before leaving with unsaved notes. Wait for **Saved**: browsers can skip the warning, and crash recovery has size limits. In Obsidian, the host handles Markdown saves and its optional File recovery plugin provides snapshots.
- Paste an image into a note to save it in `attachments/` and embed it. Obsidian has its own attachment handling.
- Install Web as an app from a supporting browser. A service worker caches the app for offline use and reports ready updates; a diagram engine that was never cached leaves its source visible offline.
- Choose theme flavors by command or in Settings, accent and icons, local fonts, font size, line height, heading scale and reading width. Configure tab width, visible tabs, preview reuse, close behavior and per-pane editor limits. Reset Web settings to defaults. Obsidian manages its own appearance and tabs.

**Obsidian-specific integration**

- Use ribbon buttons for boards, Focus and the planner, **Opal: Create canvas** / **Opal: Open canvas** and native folder context actions.
- Standard `dataview` and `tasks` fences are shared with the wider ecosystem. Opal yields standard rendering to the corresponding enabled community plugin, including Dataview inline handling or Tasks checkbox handling. Use `opal-dataview` and `opal-tasks` to select Opal explicitly in both apps. Other renderers may interpret the same source differently.
- **Settings → Opal → Clear local index** removes this vault’s cached metadata and word suggestions on this device. Live results remain in memory. Disable and re-enable Opal to rebuild from disk, for example after restoring old files with unchanged timestamps and sizes.

**Result-level parity gap:** the plugin can read file bookmarks from Obsidian’s optional core Bookmarks plugin for Dataview `file.starred`. Bookmarking a folder does not star its contents. Web has no corresponding bookmark source, so a starred-only query can return different results on identical notes.

## Moving a vault

Keep Markdown, referenced attachments, `.opalcanvas` boards, templates and snippet files together at their original relative paths. Ordinary Markdown, generated lists and checkbox edits remain text. Live query results and rendered diagrams require a compatible renderer; moving the source does not freeze the result. Export a board for someone without Opal. Neither the portable preferences file nor a local index is a backup of vault content.

In rendered task results, a target starting with a URL scheme is not treated as a vault path. Use an explicit folder path for a note such as `[[Archive/Re: meeting]]`. Use local CSV files for queries, not remote URLs or drive paths.

### Maintainer references

- Shared inventory: `packages/core/src/{modules,preferences,toolbar,tables}.ts`, `packages/core/test/` (especially Dataview parity, planner queries, recurrence and templates), `packages/canvas/ui/src/{index,export}.ts`, `packages/diagrams/test/render.test.ts`.
- Web: `apps/web/src/App.tsx`, `plugins/builtins.ts`, `components/{Settings,Explorer,EditorPane}.tsx` and `editor/livePreview.ts` under `apps/web/src/`.
- Plugin: `apps/obsidian/src/main.ts` and sibling `writing.ts`, `folders.ts`, `tables.ts`, `tasks.ts`, `dataview.ts`, `dataviewBookmarks.ts` and `toc.ts`.
