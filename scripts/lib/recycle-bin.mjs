import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { validateCleanupPath } from './path-guard.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

async function measureEntry(targetPath, maxEntries = 25_000) {
  try {
    const lstat = await fsp.lstat(targetPath);
    if (lstat.isSymbolicLink()) return { bytes: 0, files: 0 };
    if (lstat.isFile()) return { bytes: lstat.size, files: 1 };
    if (!lstat.isDirectory()) return { bytes: 0, files: 0 };
  } catch {
    return { bytes: 0, files: 0 };
  }

  let bytes = 0;
  let files = 0;
  let seen = 0;
  const stack = [targetPath];
  while (stack.length > 0 && seen < maxEntries) {
    const dir = stack.pop();
    let handle;
    try {
      handle = await fsp.opendir(dir);
    } catch {
      continue;
    }
    try {
      for await (const entry of handle) {
        seen += 1;
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          try {
            const st = await fsp.stat(full);
            bytes += st.size;
            files += 1;
          } catch {
            // ignore locked file
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return { bytes, files };
}

async function sendToWindowsRecycleBin(targets) {
  if (targets.length === 0) return [];

  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName Microsoft.VisualBasic
$raw = [Console]::In.ReadToEnd()
$items = $raw | ConvertFrom-Json
if ($items -is [string]) { $items = @($items) }
$results = @()
foreach ($p in $items) {
  try {
    if (-not (Test-Path -LiteralPath $p)) {
      $results += [pscustomobject]@{ path = $p; ok = $false; error = 'Không tìm thấy tệp/thư mục' }
      continue
    }
    $attr = (Get-Item -LiteralPath $p -Force).Attributes
    if ($attr -band [System.IO.FileAttributes]::ReparsePoint) {
      $results += [pscustomobject]@{ path = $p; ok = $false; error = 'Bỏ qua symlink/junction' }
      continue
    }
    if (Test-Path -LiteralPath $p -PathType Container) {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(
        $p,
        [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
        [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
      )
    } else {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(
        $p,
        [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
        [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
      )
    }
    $results += [pscustomobject]@{ path = $p; ok = $true; error = $null }
  } catch {
    $results += [pscustomobject]@{ path = $p; ok = $false; error = $_.Exception.Message }
  }
}
$results | ConvertTo-Json -Depth 3 -Compress
`;

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

  return new Promise((resolve, reject) => {
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { maxBuffer: 10 * 1024 * 1024, timeout: 120_000 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.trim() || err.message));
          return;
        }
        try {
          const text = stdout.trim();
          if (!text) {
            resolve([]);
            return;
          }
          const parsed = JSON.parse(text);
          const list = Array.isArray(parsed) ? parsed : [parsed];
          resolve(
            list.map((r) => ({
              path: r.path,
              ok: Boolean(r.ok),
              error: r.error ?? undefined,
            })),
          );
        } catch (parseErr) {
          reject(new Error(`Không phân tích được phản hồi Recycle Bin: ${String(parseErr)}`));
        }
      },
    );
    child.stdin?.write(JSON.stringify(targets));
    child.stdin?.end();
  });
}

async function collectContentsChildren(dirPath, minAgeDays = 0, maxBatch = 300) {
  const cutoff = minAgeDays > 0 ? Date.now() - minAgeDays * DAY_MS : undefined;
  const out = [];
  let entries;
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (out.length >= maxBatch) break;
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dirPath, entry.name);
    const guard = validateCleanupPath(full);
    if (!guard.allowed) continue;

    if (cutoff !== undefined) {
      try {
        const st = await fsp.stat(full);
        if (st.mtimeMs > cutoff) continue;
      } catch {
        continue;
      }
    }
    out.push(guard.normalized);
  }
  return out;
}

/**
 * Validate every path via Path Guard and move approved items to Windows Recycle Bin
 * (or return an exact dry-run estimate when `dryRun: true`).
 */
export async function moveToRecycleBin(requests, { dryRun = false } = {}) {
  const outcomes = [];

  for (const req of requests) {
    const check = validateCleanupPath(req.path);
    if (!check.allowed) {
      outcomes.push({
        path: req.path,
        ok: false,
        dryRun,
        blocked: true,
        bytesReclaimed: 0,
        itemsMoved: 0,
        failed: 1,
        error: check.reason,
      });
      continue;
    }

    if (!fs.existsSync(check.normalized)) {
      outcomes.push({
        path: check.normalized,
        ok: false,
        dryRun,
        blocked: false,
        bytesReclaimed: 0,
        itemsMoved: 0,
        failed: 1,
        error: 'Đường dẫn không tồn tại.',
      });
      continue;
    }

    const mode = req.mode ?? 'entry';
    let concreteTargets = [];
    if (mode === 'contents') {
      const st = await fsp.lstat(check.normalized);
      if (st.isDirectory()) {
        concreteTargets = await collectContentsChildren(check.normalized, req.minAgeDays ?? 0);
        if (concreteTargets.length === 0) {
          outcomes.push({
            path: check.normalized,
            ok: true,
            dryRun,
            blocked: false,
            bytesReclaimed: 0,
            itemsMoved: 0,
            failed: 0,
          });
          continue;
        }
      } else {
        concreteTargets = [check.normalized];
      }
    } else {
      concreteTargets = [check.normalized];
    }

    const sizeMap = new Map();
    let estBytes = 0;
    let estFiles = 0;
    for (const t of concreteTargets) {
      const m = await measureEntry(t);
      sizeMap.set(t, m);
      estBytes += m.bytes;
      estFiles += Math.max(1, m.files);
    }

    if (dryRun) {
      outcomes.push({
        path: check.normalized,
        ok: true,
        dryRun: true,
        blocked: false,
        bytesReclaimed: estBytes,
        itemsMoved: estFiles,
        failed: 0,
      });
      continue;
    }

    try {
      const CHUNK = 50;
      let bytesReclaimed = 0;
      let itemsMoved = 0;
      let failed = 0;
      let firstError;

      for (let i = 0; i < concreteTargets.length; i += CHUNK) {
        const batch = concreteTargets.slice(i, i + CHUNK);
        const batchResults = await sendToWindowsRecycleBin(batch);
        for (const r of batchResults) {
          if (r.ok) {
            const m = sizeMap.get(r.path);
            bytesReclaimed += m?.bytes ?? 0;
            itemsMoved += Math.max(1, m?.files ?? 1);
          } else {
            failed += 1;
            if (!firstError && r.error) firstError = r.error;
          }
        }
      }

      outcomes.push({
        path: check.normalized,
        ok: failed === 0 || itemsMoved > 0,
        dryRun: false,
        blocked: false,
        bytesReclaimed,
        itemsMoved,
        failed,
        error: failed > 0 ? firstError : undefined,
      });
    } catch (err) {
      outcomes.push({
        path: check.normalized,
        ok: false,
        dryRun: false,
        blocked: false,
        bytesReclaimed: 0,
        itemsMoved: 0,
        failed: concreteTargets.length,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return outcomes;
}
