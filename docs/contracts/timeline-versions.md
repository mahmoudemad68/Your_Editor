# Timeline version history

US-417. Every saved state of a timeline is an immutable version with its author and a change summary.
Any member can look at earlier versions; an Owner or Editor can undo, redo and restore, over changes
by users and by agent runs. The list of versions only grows: undo, redo and restore each save a new
version. The timelines of old versions are [kept up to a limit](#retention).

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

### Rate limit

Undo, redo and restore share one limit: 60 requests a minute for each user, over all their projects,
and 120 a minute for each project. Every request by an Owner or Editor counts, also one that ends in a
conflict. Above the limit the answer is 429 with `Retry-After` in seconds, and nothing is read or
changed. Requests above a user's own limit do not count for the project, so one member cannot use up
the share of the others. Reading is not limited.

The counters are in the memory of one API process, like those of sign-in and font validation. Several
processes each allow this much.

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
      "available": true,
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
- `available` is false when the timeline of the version is [no longer kept](#retention).
- `canUndo` and `canRedo` are for the caller: they include the role, the rule on personal edits
  and whether the state to go to is still kept.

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
only by the user who made them, whatever their role. Undo, redo and restore keep that rule. Each
version records which of these edits are in effect in it. A move to a version where another user's
edit is no longer in effect, or is in effect again, is refused with 409 and changes nothing:

- Undo stops at such an edit, and also at a restore by its author that withdrew it or brought it
  back. Redo stops in the same way.
- A restore is refused when any such edit lies between the current version and the target, also under
  later changes of other kinds. `not_undoable` means that it would revert one, `not_redoable` that it
  would only bring one back. When two users each have such an edit in between, neither can restore
  that version; each has to undo their own first.
- The author can do all three. So can every Owner and Editor when only their own edits, or no
  personal edits, differ. Plain edits and agent runs are never personal.
- The rule compares edits, not content. A version whose state equals the current one saves nothing
  and is never refused.

There is no exception for an author who left the project: their edits stay in effect below later
versions, and nobody can go back past them.

The routes of those two features keep working. An undo there is an `undo` version here. An undo, redo
or restore here updates the status that their histories show, so an edit is `committed` exactly while
it is in effect. Their undo checks only state hashes, so it also accepts a restored state. The edit is
then not the latest step of this history, and the change is recorded as a `restore`.

An agent run that is active meanwhile no longer matches the timeline, as after any other user edit.
No tool, agent run, job or worker reaches these routes or their use case.

| 409 `code`        | Routes        | Meaning                                                             |
| ----------------- | ------------- | ------------------------------------------------------------------- |
| none              | All three     | The timeline is no longer in the state `stateSha256`. Load it again |
| `nothing_to_undo` | Undo          | The first version, or the oldest one that the history knows         |
| `nothing_to_redo` | Redo          | Nothing was undone since the last edit                              |
| `not_undoable`    | Undo, restore | It would change a personal edit of another user (restore: revert)   |
| `not_redoable`    | Redo, restore | It would change a personal edit of another user (restore: repeat)   |

A 410 with the code `version_expired` means that the target state is no longer kept.

## Retention

A timeline keeps the 500 distinct states that were current most recently, and at most 32 MiB of them
as PostgreSQL stores them (compressed). A restore, undo or redo makes its state recent again. The
current state is always kept. For a 30-minute video with 4,500 captions, 32 MiB is between about 85
and 145 states, depending on the text.

Each save applies the rule, in the same transaction. It removes only timelines. No version is removed
or changed, so the creator still sees every change with its author, date and summary.

A version whose timeline is gone has `available: false`. Reading, comparing or restoring it is
refused with 410 and `version_expired`, and so is an undo or redo that would lead to it; `canUndo` and
`canRedo` are false then. The answer is never another timeline, and the current one is unchanged. When
the timeline returns to exactly that state, every version with that state is available again.

The undo buttons of the timed caption and silence histories do not depend on this. They keep their own
way back.

## Record

`editing_timeline_versions` (migration `0034`) holds one row for each version: its number, kind,
author (a user ID or an agent run ID), the full canonical commands, the hash of its state, the
versions that undo and redo go to from there, and the IDs of the caption and silence receipts that are
in effect (`personal_edits`). The first version of an older timeline takes the receipts that are
`committed` when the migration runs. The change summary is a generated column over the commands. A
trigger refuses every update and delete.

`editing_timeline_snapshots` (migration `0038`) holds each distinct state of a timeline once, under
its hash, with the newest version that has it. Undo, redo, restore and an edit that returns to a kept
state add only a version row. A trigger refuses to change a state, and to delete one outside the
retention rule. Migration `0038` moves the snapshots of existing versions there and loses none; the
first save after it applies the limits. An API process from before `0038` can still save edits, but
its version routes fail.

A deferred trigger on `editing_timelines` appends the version and keeps its state when the
transaction commits, so a version exists exactly when its change does and no writer can leave it
out. It takes the author from transaction-local settings that the store and the timeline lock set
after they checked the membership, or from the agent run. It takes the commands from the store, the
caption or silence receipt of the same transaction, or the agent step.

Version rows have no limit. One takes about 250 bytes and its commands. A timed caption command holds
all its caption blocks, as its receipt does.

## Web app

No page uses these routes yet, and the web server does not forward them.
