# Gamla Stan

A multiplayer walk through Stockholm's old town. `README.md` says what is
where and how to run it.

## Ports

The dev server is on :3200 and the presence server on :4100. Ports 3100 and
4000 belong to another project on this machine: never use them.

## Git safety

**Never run any of these without first satisfying (a) or (b):**

- `git reset --hard`
- `git checkout -- .`
- `git clean` (any flags)
- `git stash drop`
- `git filter-repo`

  (a) `git status` is clean — confirm it, do not assume it; or
  (b) ask the owner explicitly, **showing the list of files that would change**,
      and wait for an answer.

**Never with a dev server running.** Stop it first. A running `next dev` writes
into `.next` while the tree moves under it, and its recompiles overwrite the
webpack cache that would otherwise be the last copy of a lost file.

**`git filter-repo` and any history rewrite require a clean tree — commit or
stash first — and never run `gc --prune` after one on the same day.** The
rewrite discards uncommitted changes to tracked files; the `gc` is what makes
that irreversible.

**Commit at the end of every green step.** A tree that typechecks and passes its
tests is worth more in git than in a working directory. Uncommitted work is the
only kind that can be lost.

### Tools

`.githooks/pre-commit` rejects any staged file over 50 MB. It runs because
`core.hooksPath` points at `.githooks`, which is local config, so a fresh clone
must set it once: `git config core.hooksPath .githooks`.
