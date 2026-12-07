# Fleet Maintenance — agent context

Start at the repository root. [README.md](README.md) defines the assignment; the [project context](docs/project-context.md) maps its ten goals and open questions. Keep [architecture](docs/architecture.md), [schema](docs/schema.md), [plan](docs/plan.md), [decisions](docs/decisions.md), and the [prompt log](docs/ai-prompts.md) current. A proposal is not a product rule; flag conflicts for the human. [SUBMISSION.md](SUBMISSION.md) is the release checklist, not evidence of completed work.

- The human owns scope, authorizes handoffs, and decides when and where to release.
- Codex leads research, design, delegation, and independent review of the diff and evidence.
- Hermes implements authorized prompts and runs focused checks. Do not start extra agents as part of this workflow.
- Keep one small, scoped commit per verified increment. Inspect staged files, record checks and results in the assignment docs, and separate implementation checks from independent review. Keep secrets, private notes, raw transcripts, and generated artifacts out of Git. Do not push, merge, publish, or deploy without authorization.

## Graphify (local only)

Use Graphify 0.9.54 from the repo root. The project skill and references live in `.hermes/skills/graphify/`. Refresh the local AST graph with `graphify update .` after source changes; note when it was refreshed in review evidence. No app graph is expected before source files exist. Generated `graphify-out/` stays local; `.graphifyignore` excludes the vendored skills and other non-source inputs. Do not enable hooks, semantic extraction, hosted indexing, or sync for this workflow.

If a current `graphify-out/graph.json` exists, use `graphify query`, `graphify path`, or `graphify explain` to locate likely files and relationships. Verify material claims against the referenced source lines, requirements, Git diff, and focused tests. For an absent, empty, or stale graph, read the source directly.

Hermes project-skill discovery is trust-gated. After reviewing the checkout, Codex may run `hermes skills trust "$(git rev-parse --show-toplevel)"` in the intended Hermes profile, then run `hermes skills list --enabled-only` from the root and confirm `graphify` is listed as a project skill. The CLI workflow above does not require trusting the skill.
