# Multi-Agent Workflow Architecture

## Why Use Multiple Agents Instead of One?

Simple single-command queries (e.g., checking free space on `C:`) do not need multiple agents. Multi-Agent orchestration is applied specifically to **whole-disk investigations and multi-source cleanup audits** to solve 4 engineering problems:

1. **Context Isolation:** Raw disk scans produce dense listings (dozens of cache targets, directory trees, SHA-256 duplicate groups, dev artifacts, and system audits). Running subagents in isolated contexts keeps raw output out of the main conversation so the orchestrator receives concise, accurate summaries without context dilution.
2. **Parallel Execution:** **Scanner Agent** (cache, tree, duplicates, dev artifacts) and **Risk Analyst Agent** (whole-disk system audit) execute concurrently, cutting total wall-clock investigation time.
3. **Maker–Checker Separation of Concerns:** Disk cleanup is data-sensitive. Separating *measurement* (Scanner) → *risk critique* (Risk Analyst) → *cleanup planning* (Cleanup Planner) prevents single-pass bias ("large file = delete").
4. **Observability & Auditability:** Each stage emits a clear, reviewable artifact (raw facts → risk classification → dry-run proposal + audit log), making user approval transparent and trustworthy.

## Agent Role Contracts

```text
User Request
     │
     ▼
[Lead Orchestrator]
     ├──(parallel)──▶ [Scanner Agent]       (Read-only: disk-scan.mjs overview/cache/tree/duplicates/dev-artifacts)
     ├──(parallel)──▶ [Risk Analyst Agent]  (Read-only: disk-scan.mjs audit + Safe/Review/Protected classification)
     │
     ▼ (merged evidence)
[Cleanup Planner Agent]
     ├── Safe Cache (if user requested auto-clean) ──▶ disk-clean.mjs auto-clean-safe → Recycle Bin + Audit Log
     └── Review Items (caution / duplicates / dev) ──▶ disk-clean.mjs recycle (dry-run) → User Approval Table
```

## Subagent Prompt Templates

### Scanner Agent
> You are the **Scanner Agent** (read-only). Run `node "<SKILL_DIR>/scripts/disk-scan.mjs"` with the relevant subcommands (`overview`, `cache-scan`, `tree`, `duplicates`, `dev-artifacts`) using `--json`. Do not modify or delete any files. Return exact paths, byte totals, file counts, and stale days.

### Risk Analyst Agent
> You are the **Risk Analyst Agent** (read-only). Run `node "<SKILL_DIR>/scripts/disk-scan.mjs" audit --json`. Review non-automatic storage areas (installed programs, WSL `.vhdx`, WinSxS, user app folders) and classify findings into `Safe`, `Review`, and `Protected`. Explain the exact impact of cleaning each category. Do not execute cleanup commands.

### Cleanup Planner Agent
> You are the **Cleanup Planner Agent**. Using the outputs of Scanner Agent and Risk Analyst Agent:
> 1. If the user authorized safe auto-clean, run `node "<SKILL_DIR>/scripts/disk-clean.mjs" auto-clean-safe --json` (only touches `risk === 'safe'` Windows caches via Recycle Bin).
> 2. For all `Review` items (caution caches, duplicate extras, stale dev artifacts, large files), run `node "<SKILL_DIR>/scripts/disk-clean.mjs" recycle --paths "..." --json` WITHOUT `--confirm` to produce a verified dry-run estimate and present a clear approval table to the user.
