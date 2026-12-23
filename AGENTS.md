# AGENTS.md

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues for `skjo0c/tbs` (via `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Branches and pull requests

Each ticket gets its own branch, created from freshly fetched `origin/main` before the first edit and named after the ticket (`browse-concerts`). A ticket is done when the tests, typecheck and build pass, the review findings are settled, the branch is pushed, and a pull request into `main` is open with `Closes #<ticket>` in its body. This is standing approval to push that branch and open that pull request; merging is the user's call.
