# dsh-context-memory

Cross-session memory for your dsh agent — remembered and recalled instead of assumed.

**2.0.0** is a full rewrite following DevEco Code's memory plugin
(`packages/opencode/src/plugin/memory`), feature-for-feature.

## Install

```sh
dsh plugin --profile web add dsh-context-memory
```

## What a memory is

A named, typed Markdown document:

- **type**: `user` (preferences) · `feedback` (behavioral rules) · `project` (context) · `reference` (external pointers)
- **name**: stable kebab-case key; rewriting the same name updates the memory
- **description**: one-line summary shown in the index and recall
- **content**: Markdown body
- **frontmatter**: `created` / `updated`, optional `pin`, `ttl`

## Where memories live

DevEco's default `storageMode: 'global'`: one store per project under the
harness data directory, keyed by a slug of the project path —

```
$DSH_HOME/data/context-memory/memory/<projectID-slug>/
```

There is no `user` scope; the four `user` / `feedback` / `project` /
`reference` types live in the same store. Each memory is `<name>.md`;
`MEMORY.md` is the index. Recall counters ride in `recalls.jsonl`, pending TTL
expiry in `.pending-expiry.json`, consolidation state in `.auto-dream-state.json`.

## Tools

DevEco's tool set, adapted to the dsh tool registry:

| Tool | What it does |
|---|---|
| `memory-read` | List memories, or read one in full |
| `memory-write` | Create or update a memory (name, description, type, content; optional pin/ttl) |
| `memory-search` | Ranked retrieval |
| `memory-delete` | Delete a memory by name |
| `dream-trigger` | Consolidate now (merge, dedupe, mark expired); `force` bypasses gates |
| `dream-approve` | Delete all memories in the pending-expiry list |
| `dream-reject` | Keep them; clear the pending list |

## How it becomes automatic

- **System prompt**: the memory index, type descriptions, and explicit save triggers
  ("记住…", "remember that…", "以后默认…") are injected as a prompt section.
- **Recall injection**: before each step, BM25-ranked memories (optionally LLM-selected)
  are folded into the request.
- **Auto extraction**: at turn end, one model call distills the turn into memory
  operations (JSON), which are validated and applied.
- **Auto dream**: after the configured time and session gates, consolidation merges
  overlapping memories, updates stale facts, and writes TTL-expired memories to the
  pending list.
- **Expiry**: two-step. Nothing is deleted until `dream-approve` (or the panel) confirms.

All pipelines run unconditionally — there are no feature switches to toggle;
uninstalling the plugin is the only way to turn them off.

## Configuration

Tunables live in `~/.dsh/context-memory/memory-config.json`, the same file shape
DevEco Code uses, hot-reloaded on mtime change. Recognized top-level keys mirror
DevEco's plugin config:

| Key | Meaning |
|---|---|
| `memory` | Index/entrypoint limits, consolidation thresholds, storage mode |
| `expiry` | `ttlByType` (`user`/`feedback`/`project`/`reference`, days), `pinProtected`, `twoStep` |
| `extraction` | `minMessages`, turn throttle, `extractionTimeoutMs` |
| `autoDream` | `minHours`, `minSessions`, `lockStaleMs` |
| `memoryRecall` | `maxRecall`, `maxInjectChars`, `maxInjectItemChars`, `minRelevanceScore`, `recallStrategy` |
| `semanticSelection` | `enabled`, `model`, `timeoutMs`, `fallbackToKeyword` |

The settings modal writes the six process switches (`memory.enabled`,
`memoryRecall.enabled`, `extraction.enabled`, `autoDream.enabled`,
`skills.enabled`, `skills.autoTrigger`) straight into `memory-config.json`;
every toggle takes effect on the next request, no restart. Extraction and
consolidation run automatically; `dream-trigger` / `/dream` is the manual
entry for consolidation. Skill distillation has three entries, all running
the same review: the `skill-review-trigger` tool (the model calls it on
"提取技能" / "save this as a skill" style requests), the `/auto-skill` slash
command (DevEco parity — the human-facing manual entry), and the skills feed's
distill button in the panel.

## CLI

```sh
dsh-context-memory remember "always run pnpm test before pushing" --type feedback
dsh-context-memory list
dsh-context-memory recall "构建用什么"
dsh-context-memory forget pkg-exists
dsh-context-memory stats
dsh-context-memory approve       # confirm pending TTL deletions
dsh-context-memory reject        # keep them
```

## Panel

A `Context memory` console: a left rail (all / pending-expiry populations, a
clickable type distribution that filters the feed, and a store switcher for
hosts whose sessions carry no cwd) beside a main area whose top bar switches
between the two memory banks — declarative memories and procedural skills.
The memories side has search (BM25 hits with per-hit highlighting and
edit/delete actions), the feed grouped by type, and the pending-expiry card
with approve/reject. The skills side groups stored skills by category
(`<root>/<category>/<name>/SKILL.md`, DevEco's layout) with view/delete per
skill and the distill button; the viewer modal reads one skill in full.
⚙️ opens the settings modal for the six process switches.
Every writer surfaces the host's own error message, so a refusal is never a
dead click.

## Develop

```sh
npm ci
npm run typecheck
npm run build
npm test
```

Design notes: `docs/devco-memory-port-design.md`.

## License

MIT
