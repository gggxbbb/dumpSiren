# dumpSiren

## 铁律：push 必须逐次获得明确许可

**没有经过明确允许，绝对不允许执行 `git push`（以及任何向远端发布内容的操作，包括 `npm publish`、创建/更新远端 release 等）。**

- 对 push 的许可**仅单次有效**：每次 push 之前都必须单独、显式地请求并获得许可，"刚才允许过一次"不构成下一次的授权。
- commit 不需要许可，可以照常进行。
- 违反此规则是不可接受的失误，不要解释、不要找借口。

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/<feature>/` in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), recorded as `Status:` lines in issue files. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
