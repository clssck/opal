# Opal: one small project in both apps

Allow about 15 minutes after setup. Use a **new, unsynced folder** and a fresh Chrome or Edge profile. No personal notes, other community plugins or real vault permissions. Use one app at a time except for the deliberate conflict below. See the [feature catalog](FEATURES.md) for expected differences.

## Setup

From the Opal repo with dependencies installed, run `bun run build:obsidian`. Open the empty folder as a vault in Obsidian desktop, close it, then copy the contents of `apps/obsidian/dist/` into **that vault’s** `.obsidian/plugins/opal/`. When you return to Obsidian, enable Opal under **Settings → Community plugins**.

Run `bun run dev --host 127.0.0.1`, open the printed local URL and choose **Open vault…**. Select the same folder, not the demo. Create `Survey.md` and paste this in Source view:

````text
# Survey

```toc
```

## Follow up

```opal-tasks
not done
description includes Collect samples
```

```opal-dataview
TASK WHERE contains(text, "Collect samples")
```

- [ ] Collect samples

```opal-mermaid
flowchart LR
A[Collect] --> B[Analyze]
```

End of survey
````

## Try it as a user

1. **Write and switch (Web).** Create `Log.md`. Type `blue notebook`, switch to Survey immediately and switch back. Add a word and immediately try to reload. If prompted, cancel. Wait for **Saved**, reload and reopen the vault. **Pass:** the latest line survives in the app and on disk; a saved note needs no leave warning. If autosave won the race, retry the warning once.
2. **Handle a conflict (Web).** Keep Log open. In a separate text editor, append `disk version` to the saved file and save. Without reopening Log in Web, add `browser version` there. **Pass:** if Web still showed stale text, it warns instead of silently overwriting the disk change. Choose **Use disk** and verify `disk version` remains. If the external edit already appeared, mark the conflict **not exercised**. Stop on any silent loss.
3. **Plan and draw (Web).** In Survey, switch to Live Preview and click the last line. Check the outline, two views of the same task and the Collect → Analyze diagram. Complete the task in the Dataview result. Create a canvas, draw a rectangle, undo and redo. Wait for **Saved** and close Web. **Pass:** the open-task result disappears, the other is checked and the source has one completed task, not two.
4. **Pick up in Obsidian.** Enable Opal, open Survey in Live Preview and open the `.opalcanvas` board. **Pass:** the task is still done, the diagram renders and the board has one rectangle. Uncheck the task in the query. Verify it returns to the open list and the Markdown has one unchecked source line.
5. **Recover and reopen (Obsidian).** In **Settings → Opal**, activate **Clear local index** with the keyboard. Check the success notice and the still-visible query. Disable and re-enable Opal, then reopen Survey. Open and close a popout window with the note a few times. **Pass:** the task returns once per query, the files are intact and one click still performs one action. Note any duplicate controls, lost focus or increasing lag. Close Obsidian after saving.
6. **Check trust and cleanup (Web).** Reopen the folder. Check the task is open. In Settings, **Save to vault**, then **Load from vault** and cancel with Escape. **Pass:** no settings are replaced without confirmation. Choose **Forget vault access on this device**. Reload: the saved folder shortcut should be gone, but Survey, Log and the board should still be on disk. Stop the dev server with Ctrl+C.

**Send back:** step number, pass/fail/not exercised, browser or Obsidian version, what you expected, what happened, and whether the file on disk differs. Include the first confusing label or extra step, even if everything worked. For a failure, keep the test folder and share only synthetic text or a cropped screenshot.
