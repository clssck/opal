# Opal: one small project in both apps

Allow about 15 minutes after setup. Use a **new, unsynced folder** and a fresh Chrome or Edge profile. No personal notes, other community plugins or real vault permissions. Use one app at a time except for the deliberate conflict below. See the [feature catalog](FEATURES.md) for expected differences.

## Setup

From the Opal repo with dependencies installed, run `bun run build:obsidian`. Open the empty folder as a vault in Obsidian desktop, close it, then copy the contents of `apps/obsidian/dist/` into **that vault’s** `.obsidian/plugins/opal-tools/`. When you return to Obsidian, enable Opal under **Settings → Community plugins**.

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
6. **Check trust and cleanup (Web).** Reopen the folder. Check the task is open (done if you ran the optional checks below). In Settings, **Save to vault**, then **Load from vault** and cancel with Escape. **Pass:** no settings are replaced without confirmation. Choose **Forget vault access on this device**. Reload: the saved folder shortcut should be gone, but Survey, Log and the board should still be on disk. Stop the dev server with Ctrl+C.

### Optional: compare the new controls before step 6

Reopen the folder in Web after step 5. Finish these checks before forgetting access.

- In Web, put the cursor on Survey’s unchecked source task. Run **Edit task at cursor**, set the due date to today and save. Run **Toggle task status at cursor** twice. From a note in a new subfolder, run **Open or create the current folder note** twice. Expect the same folder note, not a duplicate.
- In Web Settings, choose **Edit** beside **Snippets file**, add `zztest: field visit` and save or create. Close Web. In Obsidian, verify the same line in Opal’s snippet editor and cancel. Type `zztest` on a blank note line, wait for the suggestion and press Tab. Expect `field visit`.
- In Obsidian, run **Opal: Open Focus**. Find the task under **Today**, click its title to open Survey, then complete it from Focus. Expect the count to drop and only that source task to change. Close Obsidian after saving.

**Send back:** step number, pass/fail/not exercised, browser or Obsidian version, what you expected, what happened, and whether the file on disk differs. Include the first confusing label or extra step, even if everything worked. For a failure, keep the test folder and share only synthetic text or a cropped screenshot.
