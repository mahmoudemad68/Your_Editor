# Timeline version history

US-417. Every saved state of a timeline is an immutable version with its author and a change summary.
Any member can look at earlier versions; an Owner or Editor can undo, redo and restore, over changes
by users and by agent runs. History only grows: undo, redo and restore each save a new version.

## Routes

All are under `/projects/{projectId}/timelines/{timelineId}`. Times are decimal strings of integer
microseconds ([ADR-008](../architecture/adr/008-integer-time.md)).

| Route                              | Role          | Effect                                                       |
| ---------------------------------- | ------------- | ------------------------------------------------------------ |
| `GET /versions[?before=…]`         | Any member    | 100 versions, newest first, and whether undo or redo is open |
| `GET /versions/{version}`          | Any member    | One version with its timeline                                |
| `GET /versions/{version}/diff`     | Any member    | Counts what it changed. `?from=…` names another base version |
| `POST /undo`                       | Owner, Editor | Reverts the latest change                                    |
| `POST /redo`                       | Owner, Editor | Repeats the change that was undone last                      |
| `POST /versions/{version}/restore` | Owner, Editor | Saves the exact timeline of that version as the newest one   |

The access rules are those of the other timeline routes: 401 signed out, 403 for a cookie mutation
without its CSRF token and for a Viewer who tries to change something, 404 for a non-member, a
timeline of another project and a version that does not exist.

### Versions

```json
{
  "stateSha256": "…",
  "currentVersion": 6,
  "canUndo": true,
  "canRedo": false,
  "versions": [
    {
      "version": 6,
      "kind": "edit",
      "author": { "kind": "agent", "self": false, "agentRunId": "…" },
      "commands": ["TrimClip"],
      "sourceVersion": null,
      "stateSha256": "…",
      "createdAt": "2026-12-25T06:00:00.000Z"
    }
  ]
}
```

- `kind` is `created`, `edit`, `undo`, `redo` or `restore`.
- `author.kind` is `user`, `agent` or `system`. `self` marks the caller's own versions. Like the
  caption and silence histories, the answer does not name another member. The database keeps the ID.
  `system` is a state whose author was never recorded: the first version of a timeline that is older
  than migration `0034`, or a write by a process that names no author.
- `commands` is the change summary: the types of the [edit commands](../domain/EDIT_COMMANDS.md) of an
  `edit`, in order. The diff counts added, removed and changed sources, tracks, clips, transitions
  and timed caption tracks, and shows duration, frame size, audio mix and font changes.
- `sourceVersion` is the version that an undo, redo or restore brought back.
- `canUndo` and `canRedo` are for the caller: they include the role and the rule on personal edits.

### Undo, redo and restore

The body is `{ "stateSha256": "…" }`, the state that the caller sees, and nothing else. The server
locks the timeline and the caller's membership and compares the hash. The answer has the `timeline`,
its `stateSha256` and the `version` that is current now.

The result is byte-equal to the canonical snapshot of the target version, with the same hash.

- Undo walks back one saved change at a time, whoever made it. An agent run saves one version for
  each tool step, so undoing a run of three edits takes three undos, or one restore.
- A new edit or a restore after an undo ends the redo branch. The versions of that branch stay in the
  history and can be restored.
- A restore can be undone. Restoring the state that is already current saves nothing.

**Personal edits.** Timed captions and [reviewed silence removals](silence-review.md) can be undone
only by the user who made them. The same holds here, with the same refusal, and for redo. When such
an edit of somebody else is on top, undo stops there. A restore does not: it is a new change by the
caller, not an undo of that edit, and every Owner and Editor may make it.

The routes of those two features keep working. An undo there is an `undo` version here, and an undo
or redo here updates the status that their histories show. Their undo checks only state hashes, so it
also accepts a restored state. The edit is then not the latest step of this history, and the change
is recorded as a `restore`.

An agent run that is active meanwhile no longer matches the timeline, as after any other user edit.
No tool, agent run, job or worker reaches these routes or their use case.

| 409 `code`        | Meaning                                                             |
| ----------------- | ------------------------------------------------------------------- |
| none              | The timeline is no longer in the state `stateSha256`. Load it again |
| `nothing_to_undo` | The first version, or the oldest one that the history knows         |
| `nothing_to_redo` | Nothing was undone since the last edit                              |
| `not_undoable`    | The latest change is a personal edit of another user                |
| `not_redoable`    | The next change is a personal edit of another user                  |

## Record

`editing_timeline_versions` (migration `0034`) holds one row for each version: its number, kind,
author (a user ID or an agent run ID), the full canonical commands, the snapshot with its hash, and
the versions that undo and redo go to from there. The change summary is a generated column over the
commands. A trigger refuses every update and delete.

A deferred trigger on `editing_timelines` appends the row when the transaction commits, so a version
exists exactly when its change does and no writer can leave it out. It takes the author from
transaction-local settings that the store and the timeline lock set after they checked the
membership, or from the agent run. It takes the commands from the store, the caption or silence
receipt of the same transaction, or the agent step.

Each version stores a whole snapshot. There is no retention limit yet.

## Web app

No page uses these routes yet, and the web server does not forward them.
