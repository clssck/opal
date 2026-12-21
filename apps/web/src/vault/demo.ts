import { localDay } from '@opal/core/planner/model'
import { projectHome } from '@opal/core/project'

// Sample notes seeded into an OPFS demo vault on first run. They showcase the
// feature set (wikilinks, tags, tasks, callouts, frontmatter, math, code) and
// double as a fixture for headless testing where the FSA picker can't run.

export interface DemoNote {
  path: string
  content: string
}

export const DEMO_VAULT_DIR = 'opal-demo-v8'
export const DEMO_VAULT_ID = 'opfs:demo'

export const DEMO_VAULT_ACTIONS = {
  open: {
    label: 'Open demo vault',
    commandName: 'Demo vault: Open',
  },
  reset: {
    label: 'Reset and open demo vault',
    commandName: 'Demo vault: Reset and open',
  },
} as const

function demoDay(offset: number): string {
  const date = new Date()
  date.setDate(date.getDate() + offset)
  return localDay(date)
}

export const DEMO_NOTES: DemoNote[] = [
  {
    path: 'Welcome.md',
    content: `---
title: Welcome to Opal
tags: [start-here, meta]
created: 2026-06-24
---

# Welcome to Opal

Opal edits your **Obsidian** vault right in the browser — nothing is installed.
Production builds do not send vault content to the app host.

## Try these

- Open [[Wikilinks & Backlinks]] to see linking in action.
- Check off something in [[Tasks]].
- Skim the [[Callouts]] gallery.
- Browse the [[Index]] for a map of every note.
- Click the **Projects** folder to open its dashboard. Use **New note from template** to try [[Templates/Meeting|Meeting]].
- Press \`Ctrl/Cmd + O\` for the quick switcher, \`Ctrl/Cmd + P\` for commands.

> [!tip] This is a demo vault
> Open your *real* folder with the **Open vault** button to edit your own notes.

#welcome
`,
  },
  {
    path: 'Wikilinks & Backlinks.md',
    content: `---
tags: [feature]
---

# Wikilinks & Backlinks

Type \`[[\` to link notes. This one points back to [[Welcome]].

Aliased links work too: [[Tasks|my task list]].

Open the **Backlinks** panel to see every note that links here.

#feature #linking
`,
  },
  {
    path: 'Tasks.md',
    content: `---
tags: [feature, productivity]
---

# Tasks

- [x] Open the demo vault
- [ ] Open my real vault
- [ ] Switch Catppuccin flavor (Latte / Frappé / Macchiato / Mocha)
- [ ] Link this to [[Welcome]]

Tasks toggle live and save straight back to the file.

#feature
`,
  },
  {
    path: 'Callouts.md',
    content: `---
tags: [feature, reference]
---

# Callouts

> [!note] Note
> Obsidian-style callouts render natively.

> [!warning] Heads up
> External edits are detected so Opal never clobbers them.

> [!example] Math
> Inline $e^{i\\pi} + 1 = 0$ and a block:
> $$\\int_0^1 x^2 \\, dx = \\tfrac{1}{3}$$

\`\`\`ts
// Code blocks are syntax-highlighted.
const greet = (name: string) => \`hello \${name}\`
\`\`\`

#feature
`,
  },
  {
    path: 'Daily/2026-06-24.md',
    content: `---
tags: [daily]
---

# 2026-06-24

Daily notes land in \`Daily/\`. Related: [[Welcome]].

- [ ] Plan the week

#daily
`,
  },
  {
    path: 'Planner.md',
    content: `---
tags: [planner]
---

# Planner

Open **Tasks & Calendar** from the command palette. Drag a task to another date or edit its deadline, priority and reminder. Reminders appear while the vault is open.

- [ ] Pay rent ⏫ 🔁 every month 📅 ${demoDay(-1)} #home
- [/] Write standup notes 🔁 every weekday 📅 ${demoDay(0)} #work
- [ ] Plan summer trip 🔼 📅 ${demoDay(4)} #travel
- [ ] Someday: learn the cello
- [x] Ship Opal v1 📅 2026-06-18 ✅ 2026-06-24

## Due this week

\`\`\`tasks
not done
due before in 7 days
sort by due
\`\`\`
`,
  },
  {
    path: 'Projects/Projects.md',
    content: projectHome('Projects'),
  },
  {
    path: 'Templates/Meeting.md',
    content: `# {{title}}

{{date:dddd, D MMMM YYYY}} · {{time:HH:mm}}

## {{prompt:Topic|Planning}}

Attendees: {{prompt:Attendees}}

## Decisions

## Next steps
`,
  },
  {
    path: 'Projects/Alpha.md',
    content: `# Alpha

Linked from the [[Projects]] map.

- [ ] Alpha milestone 📅 2026-06-28
`,
  },
  {
    path: 'Projects/Beta.md',
    content: `# Beta

- [x] Beta kickoff ✅ 2026-06-22
`,
  },
  {
    path: 'Sandbox.md',
    content: `# Sandbox

Live preview renders **bold**, *italic*, ==highlight==, ~~strike~~ and a [[Welcome]] link.

Inside a code block these stay raw (no decorations):

~~~md
[[NotALink]] ==notHighlight== ~~notStrike~~
~~~

Inline \`[[alsoRaw]]\` is untouched too.
`,
  },
  {
    path: 'Books/Dune.md',
    content: `# Dune

Frank Herbert's desert epic.

rating:: 9
author:: Frank Herbert
#book
`,
  },
  {
    path: 'Books/Hyperion.md',
    content: `# Hyperion

rating:: 8
author:: Dan Simmons
#book
`,
  },
  {
    path: 'Dataview.md',
    content: `# Dataview

Edit the rating or author in a book note to update these results. Click a heading to sort, then click twice more to restore query order.

This dashboard has \`= length(this.file.inlinks)\` incoming links.

Books, highest-rated first:

\`\`\`dataview
TABLE rating AS "Rating", author AS "Author"
FROM #book
SORT rating DESC
\`\`\`

Books and their authors:

\`\`\`dataview
LIST author FROM #book
SORT file.name ASC
\`\`\`

Open tasks in Projects:

\`\`\`dataview
TASK FROM "Projects"
WHERE !completed
SORT due ASC
GROUP BY file.link
\`\`\`

Books grouped by rating:

\`\`\`dataview
TABLE WITHOUT ID key AS "Rating", rows.file.link AS "Books", length(rows) AS "Count"
FROM #book
GROUP BY rating
SORT key DESC
\`\`\`

Upcoming project deadlines:

\`\`\`dataview
CALENDAR task.due
FROM "Projects"
FLATTEN file.tasks AS task
WHERE !task.completed AND task.due
\`\`\`
`,
  },
  {
    path: 'Assets/opal.svg',
    content: `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" rx="16" fill="#cba6f7"/><circle cx="40" cy="40" r="18" fill="#1e1e2e"/></svg>`,
  },
  {
    path: 'Image.md',
    content: `# Image

An embedded vault image renders inline in live and reading view:

![[opal.svg]]
`,
  },
  {
    path: 'Index.md',
    content: `---
title: Index
tags: [moc, start-here]
---

# Index

A map of content for this demo vault — click any link to jump around.

## Start here

- [[Welcome]] — what Opal is and why it's local-first.
- [[Wikilinks & Backlinks]] — how linking works.
- [[Tasks]] — interactive checkboxes.

## Guides

- [[Formatting]] — the Markdown Opal renders.
- [[Math]] — inline and block LaTeX.
- [[Keyboard Shortcuts]] — every hotkey.
- [[Callouts]] — the callout gallery.

## Collections

- [[Planner]] — dated tasks that feed the Focus panel.
- [[Dataview]] — live queries over your notes.
- [[Projects]] — a project dashboard with a Waypoint map, tasks and recent changes.

#moc
`,
  },
  {
    path: 'Guides/Formatting.md',
    content: `---
tags: [guide, reference]
---

# Formatting

Opal renders standard Markdown plus Obsidian extras. Back to the [[Index]].

## Inline

**Bold**, *italic*, ==highlight== and ~~strikethrough~~ all render live, as do [[Wikilinks & Backlinks|wikilinks]].

## Lists

- Nested
  - bullets
- Numbered lists too

## Blocks

> A blockquote for emphasis.

For fenced code and syntax highlighting, see [[Callouts]]. For LaTeX, see [[Math]].

#guide
`,
  },
  {
    path: 'Guides/Math.md',
    content: `---
tags: [guide, reference]
---

# Math

LaTeX renders inline and as blocks. Back to the [[Index]] or the [[Formatting]] guide.

Inline: the identity $e^{i\\pi} + 1 = 0$ sits in a sentence.

Block:

$$\\int_0^1 x^2 \\, dx = \\tfrac{1}{3}$$

$$\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}$$

#guide
`,
  },
  {
    path: 'Guides/Keyboard Shortcuts.md',
    content: `---
tags: [guide, reference]
---

# Keyboard Shortcuts

These also live in the command palette. Back to the [[Index]].

| Action | Shortcut |
| --- | --- |
| Command palette | Ctrl/Cmd + P |
| Quick switcher | Ctrl/Cmd + O |
| Search all notes | Ctrl/Cmd + Shift + F |
| Cycle view mode | Ctrl/Cmd + E |
| New note | Ctrl/Cmd + N |
| Toggle file explorer | Ctrl/Cmd + B |

#guide
`,
  },
  {
    path: 'Daily/2026-06-25.md',
    content: `---
tags: [daily]
---

# 2026-06-25

Today's note. Yesterday: [[Daily/2026-06-24|2026-06-24]]. This week's plan lives in the [[Planner]].

- [ ] Review the [[Index]]
- [ ] Reply to standup 📅 2026-06-25

#daily
`,
  },
  {
    path: 'Projects/Gamma.md',
    content: `# Gamma

Part of the [[Projects]] map, alongside [[Alpha]] and [[Beta]].

- [ ] Gamma kickoff 📅 2026-06-30 ⏫
- [ ] Draft the Gamma spec

#project
`,
  },
  {
    path: 'Books/Neuromancer.md',
    content: `# Neuromancer

The novel that defined cyberpunk. Appears in [[Dataview]].

rating:: 9
author:: William Gibson
#book
`,
  },
  {
    path: 'Books/The Left Hand of Darkness.md',
    content: `# The Left Hand of Darkness

Ursula K. Le Guin's classic. Appears in [[Dataview]].

rating:: 10
author:: Ursula K. Le Guin
#book
`,
  },
  {
    path: 'TOC.md',
    content: `# Introduction

Type \`%% toc %%\` in any note and it expands into a live, nested map of the note's headings — kept in sync on save. Click an entry to jump to that heading; put your cursor in the block to see the %% markers and edit or remove them.

%% Begin TOC %%
- [[TOC#Introduction|Introduction]]
	- [[TOC#Background|Background]]
	- [[TOC#Goals|Goals]]
- [[TOC#Implementation|Implementation]]
	- [[TOC#Architecture|Architecture]]
		- [[TOC#Components|Components]]
	- [[TOC#Testing|Testing]]
- [[TOC#Conclusion|Conclusion]]
%% End TOC %%

## Background

Some background.

## Goals

The goals.

# Implementation

## Architecture

### Components

Component details.

## Testing

How we test.

# Conclusion

Wrap up.
`,
  },
]
