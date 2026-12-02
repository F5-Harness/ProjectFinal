---
name: disk-management
description: >
  Manage, audit, and safely reclaim Windows disk space using a zero-dependency Node.js
  CLI toolkit and a Multi-Agent workflow (Scanner, Risk Analyst, Cleanup Planner).
  Use when the user asks to check disk usage, find large folders/files, locate SHA-256
  duplicate files or stale dev artifacts (node_modules, .venv, target, dist), clean
  safe Windows caches, or run periodic storage health checks. Never deletes permanently
  and hard-blocks protected Windows system paths such as C:\Windows\System32.
---

# Disk Management Skill (`disk-management`)

Portable, zero-dependency Windows disk management skill designed for AI coding agents and Multi-Agent workflows. All scripts live inside `scripts/` and run directly on Node.js (`>= 22`) without installing external packages.

## Hard Safety Invariants (Non-Negotiable)

1. **Never run raw shell delete commands** (`Remove-Item`, `rm`, `del`, `rmdir`, `Clear-RecycleBin`). Every deletion MUST go through `scripts/disk-clean.mjs`.
2. **Never touch protected Windows paths.** `scripts/lib/path-guard.mjs` hard-blocks `C:\Windows\System32`, `C:\Windows` (except `Temp` / `SoftwareDistribution\Download`), `Program Files`, `Program Files (x86)`, `$Recycle.Bin`, `System Volume Information`, `Boot`, `Recovery`, drive roots, user home root, UNC paths, and symlinks/junctions.
3. **Recycle Bin only.** Every cleanup routes to the Windows Recycle Bin (`.NET Microsoft.VisualBasic.FileIO.FileSystem`) and appends an entry to the Audit Log (`audit-log.jsonl`).
4. **Clear autonomy boundary:**
   - **Auto-Clean (`auto-clean-safe`):** Allowed ONLY for known-safe Windows cache targets (`risk === 'safe'`, such as aged temp files, package manager caches, browser/editor caches, crash dumps).
   - **Dry-Run + Explicit User Approval (`recycle`):** Mandatory for ALL `caution` targets, duplicate files, dev artifacts (`node_modules`, `.venv`, `target`, `dist`), and user files. Always run `recycle` without `--confirm` first, present the risk-classified plan, and pass `--confirm` ONLY after the user approves the exact paths.
5. **Evidence before advice.** Never guess file sizes or paths; run the read-only scanner scripts first.

---

## Multi-Agent Coordination Protocol

For simple one-off checks (e.g., "how much free space on C:?"), run a single scanner command directly.

For **whole-disk investigations, cleanup audits, or multi-source analysis**, split work across 3 specialist subagents (read `references/multi-agent-workflow.md` for full role prompts and rationale):

1. **Scanner Agent (Read-only):** Runs `disk-scan.mjs` (`overview`, `cache-scan`, `tree`, `duplicates`, `dev-artifacts`) in an isolated context and returns concise, structured facts.
2. **Risk Analyst Agent (Read-only, runs in parallel with Scanner):** Runs `disk-scan.mjs audit`, evaluates non-automatic storage areas (installed programs, WSL `.vhdx`, WinSxS, app data), and classifies every candidate into `Safe`, `Review`, or `Protected`.
3. **Cleanup Planner Agent (Runs after Scanner + Risk Analyst):**
   - If the user asked to auto-clean safe junk, executes `disk-clean.mjs auto-clean-safe` (Recycle Bin + Audit Log).
   - For all remaining `Review` items, runs `disk-clean.mjs recycle --paths "..."` **without `--confirm`** (dry-run) and outputs a clear approval table for the user.

---

## CLI Toolkit Reference

Resolve all script paths relative to this skill's directory (`<SKILL_DIR>`). Append `--json` to any command for structured JSON output.

### 1. Read-Only Scanning (`scripts/disk-scan.mjs`)

| Goal | Command |
|---|---|
| List drives & cache catalog | `node "<SKILL_DIR>/scripts/disk-scan.mjs" overview --json` |
| Scan Windows caches | `node "<SKILL_DIR>/scripts/disk-scan.mjs" cache-scan --drive C: --json` |
| Whole-disk audit (non-auto areas) | `node "<SKILL_DIR>/scripts/disk-scan.mjs" audit --json` |
| Directory tree & top large files | `node "<SKILL_DIR>/scripts/disk-scan.mjs" tree --path "C:\Users\<user>\Downloads" --json` |
| 3-stage SHA-256 duplicates | `node "<SKILL_DIR>/scripts/disk-scan.mjs" duplicates --path "C:\Users\<user>\Downloads" --min-mb 1 --json` |
| Stale dev artifacts | `node "<SKILL_DIR>/scripts/disk-scan.mjs" dev-artifacts --path "C:\Projects" --json` |

### 2. Safe Cleanup & Audit Log (`scripts/disk-clean.mjs`)

| Goal | Command |
|---|---|
| Dry-run safe cache auto-clean | `node "<SKILL_DIR>/scripts/disk-clean.mjs" auto-clean-safe --dry-run --json` |
| Auto-clean Safe Windows caches → Recycle Bin | `node "<SKILL_DIR>/scripts/disk-clean.mjs" auto-clean-safe --drive C: --json` |
| Dry-run specific paths (always run first) | `node "<SKILL_DIR>/scripts/disk-clean.mjs" recycle --paths "<p1>;<p2>" --json` |
| Execute approved paths → Recycle Bin | `node "<SKILL_DIR>/scripts/disk-clean.mjs" recycle --paths "<p1>;<p2>" --confirm --json` |
| View cleanup audit log | `node "<SKILL_DIR>/scripts/disk-clean.mjs" history --limit 20` |

### 3. Periodic Threshold Monitoring (`scripts/disk-monitor.mjs`)

| Goal | Command |
|---|---|
| Check drive thresholds | `node "<SKILL_DIR>/scripts/disk-monitor.mjs" check --warn-pct 15 --crit-pct 8 --min-gb 20 --json` |
| Check + auto-clean Safe cache on alert | `node "<SKILL_DIR>/scripts/disk-monitor.mjs" check --auto-clean-safe --json` |

---

## Standard Output Format to User

When reporting findings or proposing cleanup, always structure your response cleanly:
1. **Drive Summary:** Exact free/used/total bytes and percentage per drive.
2. **Auto-Cleaned Safe Items (if executed):** Reclaimed bytes, target IDs, confirmation that files are in the Windows Recycle Bin.
3. **Needs Review (Dry-Run Proposal):** Table with `Path`, `Size`, `Category`, `Risk`, and `Impact / Rebuild command`. Ask the user which items to approve before running `recycle --confirm`.
4. **Protected / Manual Guidance:** Large areas that cannot be auto-cleaned (WinSxS, WSL images, installed apps) with safe manual steps.

## References

- `references/safety-policy.md` — Path Guard rules, risk taxonomy, Recycle Bin recovery, and Audit Log schema.
- `references/multi-agent-workflow.md` — Why Multi-Agent is used, role contracts, parallel execution flow, and subagent prompt templates.
