# Safety Policy & 5-Layer Protection Model

## 1. Risk Taxonomy

| Risk Level | Scope | Allowed Action |
|---|---|---|
| **Safe** | Verified regenerable Windows caches (`risk === 'safe'`: package manager caches, browser/editor caches, crash dumps, superseded update packages, rotated logs) | Eligible for `auto-clean-safe` (moves eligible contents to Windows Recycle Bin + records Audit Log) |
| **Review** | Caution caches, SHA-256 duplicate copies, stale dev artifacts (`node_modules`, `.venv`, `target`, `dist`), large user files | Must run `recycle` in dry-run mode first; executes only after explicit user confirmation (`--confirm`) |
| **Protected** | OS directories, installed executables, drive roots, user home root, UNC paths, symlinks/junctions | Permanently blocked by Path Guard; never eligible for cleanup |

## 2. Hard Path Guard (`scripts/lib/path-guard.mjs`)

Every candidate path is normalized and checked before any filesystem mutation:
- **Blocked OS Roots:** `Windows` (except `Windows\Temp` and `Windows\SoftwareDistribution\Download`), `Program Files`, `Program Files (x86)`, `System Volume Information`, `$Recycle.Bin`, `$Windows.~BT`, `$Windows.~ws`, `Recovery`, `Boot`, `EFI`, `PerfLogs`, `MSOCache`.
- **Blocked Subpaths:** `ProgramData\Microsoft\Windows`, `Windows Defender`, `Crypto`, `Package Cache`.
- **Blocked Structural Paths:** Drive roots (`C:\`, `D:\`), `%USERPROFILE%`, `C:\Users`, UNC/network paths (`\\server\share`), device paths (`\\?\...`).
- **Symlink / Junction Protection:** Uses `fs.lstatSync` + `fs.realpathSync` to reject symbolic links and reparse points so a disguised link cannot escape into `C:\Windows\System32`.

## 3. Recoverable Deletion (Windows Recycle Bin)

`scripts/lib/recycle-bin.mjs` invokes native `.NET Microsoft.VisualBasic.FileIO.FileSystem` (`RecycleOption.SendToRecycleBin`) via PowerShell with JSON passed strictly over `stdin` (preventing shell injection).
- Files and directories can be restored directly from the Windows Recycle Bin.
- Cache folder cleanup (`mode: 'contents'`) preserves the root cache directory and respects `minAgeDays` so recently created active files are untouched.

## 4. Append-Only Audit Log

Every real cleanup appends a JSON line to `%USERPROFILE%\.disk-management-skill\audit-log.jsonl` (overridable with `DISK_SKILL_DATA_DIR`), capturing timestamp, action, destination (`windows-recycle-bin`), reclaimed bytes, moved item count, and per-path outcomes.
