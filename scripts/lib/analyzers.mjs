import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { validateScanPath } from './path-guard.mjs';

const SKIP_SYSTEM_DIRS = new Set([
  '$recycle.bin',
  'system volume information',
  '$windows.~bt',
  '$windows.~ws',
]);

const SKIP_DUP_DIRS = new Set(['node_modules', '.git', ...SKIP_SYSTEM_DIRS, 'windows']);

const ARTIFACT_RULES = {
  node_modules: {
    kind: 'node_modules',
    rebuildHint: 'Khôi phục bằng `pnpm install` hoặc `npm install`.',
    verifyParent: ['package.json'],
  },
  '.venv': {
    kind: 'python_venv',
    rebuildHint: 'Khôi phục bằng `python -m venv .venv` hoặc `uv sync`.',
  },
  venv: {
    kind: 'python_venv',
    rebuildHint: 'Khôi phục bằng `python -m venv venv` + cài requirements.',
    verifyParent: ['pyproject.toml', 'requirements.txt', 'setup.py'],
  },
  target: {
    kind: 'rust_target',
    rebuildHint: 'Khôi phục bằng `cargo build` hoặc `mvn compile`.',
    verifyParent: ['Cargo.toml', 'pom.xml'],
  },
  dist: {
    kind: 'build_output',
    rebuildHint: 'Tạo lại bằng lệnh build dự án.',
    verifyParent: ['package.json', 'tsconfig.json', 'vite.config.ts', 'vite.config.js'],
  },
  build: {
    kind: 'build_output',
    rebuildHint: 'Tạo lại bằng lệnh build dự án.',
    verifyParent: ['package.json', 'build.gradle', 'build.gradle.kts', 'CMakeLists.txt'],
  },
  '.next': {
    kind: 'build_output',
    rebuildHint: 'Tạo lại bằng `next build` / `next dev`.',
    verifyParent: ['package.json'],
  },
  '.nuxt': {
    kind: 'build_output',
    rebuildHint: 'Tạo lại bằng `nuxt prepare` / `nuxt build`.',
    verifyParent: ['package.json'],
  },
  '.turbo': {
    kind: 'cache_dir',
    rebuildHint: 'Cache tự tái tạo khi chạy Turborepo.',
  },
  __pycache__: {
    kind: 'cache_dir',
    rebuildHint: 'Python tự biên dịch lại bytecode khi chạy.',
  },
};

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u += 1;
  }
  return `${val.toFixed(u === 0 ? 0 : u >= 3 ? 2 : 1)} ${units[u]}`;
}

async function measureSubtree(dirPath, budget, extMap, largestFiles, topFilesLimit) {
  let bytes = 0;
  let files = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    if (budget.remaining <= 0) return { bytes, files, truncated: true };
    const current = stack.pop();
    let handle;
    try {
      handle = await fsp.opendir(current);
    } catch {
      continue;
    }
    try {
      for await (const entry of handle) {
        budget.remaining -= 1;
        if (budget.remaining <= 0) return { bytes, files, truncated: true };
        if (entry.isSymbolicLink()) continue;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          if (SKIP_SYSTEM_DIRS.has(entry.name.toLowerCase())) continue;
          budget.totalDirs += 1;
          stack.push(full);
        } else if (entry.isFile()) {
          try {
            const st = await fsp.stat(full);
            bytes += st.size;
            files += 1;
            const ext = (path.extname(entry.name).toLowerCase() || '(không đuôi)').slice(0, 20);
            const prev = extMap.get(ext);
            if (prev) {
              prev.bytes += st.size;
              prev.files += 1;
            } else {
              extMap.set(ext, { bytes: st.size, files: 1 });
            }
            if (st.size > 0) {
              if (largestFiles.length < topFilesLimit) {
                largestFiles.push({ path: full, name: entry.name, bytes: st.size, mtimeMs: st.mtimeMs, ext });
                if (largestFiles.length === topFilesLimit) largestFiles.sort((a, b) => b.bytes - a.bytes);
              } else if (st.size > largestFiles[largestFiles.length - 1].bytes) {
                largestFiles[largestFiles.length - 1] = { path: full, name: entry.name, bytes: st.size, mtimeMs: st.mtimeMs, ext };
                largestFiles.sort((a, b) => b.bytes - a.bytes);
              }
            }
          } catch {
            // ignore locked file
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return { bytes, files, truncated: false };
}

export async function scanDirectoryTree(rawRoot, options = {}) {
  const startedAt = Date.now();
  const check = validateScanPath(rawRoot);
  if (!check.allowed) throw new Error(check.reason);

  const root = check.normalized;
  const maxEntries = Math.max(2000, Math.min(options.maxEntries ?? 60_000, 250_000));
  const topFilesLimit = Math.max(5, Math.min(options.topFiles ?? 30, 100));

  const budget = { remaining: maxEntries, totalDirs: 0 };
  const extMap = new Map();
  const largestFiles = [];
  const children = [];
  let totalBytes = 0;
  let totalFiles = 0;
  let truncated = false;

  const topEntries = await fsp.readdir(root, { withFileTypes: true });
  for (const entry of topEntries) {
    if (budget.remaining <= 0) {
      truncated = true;
      break;
    }
    if (entry.isSymbolicLink()) continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_SYSTEM_DIRS.has(entry.name.toLowerCase())) continue;
      budget.totalDirs += 1;
      const sub = await measureSubtree(full, budget, extMap, largestFiles, topFilesLimit);
      totalBytes += sub.bytes;
      totalFiles += sub.files;
      if (sub.truncated) truncated = true;
      children.push({ name: entry.name, path: full, bytes: sub.bytes, files: sub.files, kind: 'dir', share: 0 });
    } else if (entry.isFile()) {
      budget.remaining -= 1;
      try {
        const st = await fsp.stat(full);
        totalBytes += st.size;
        totalFiles += 1;
        const ext = (path.extname(entry.name).toLowerCase() || '(không đuôi)').slice(0, 20);
        const prev = extMap.get(ext);
        if (prev) {
          prev.bytes += st.size;
          prev.files += 1;
        } else {
          extMap.set(ext, { bytes: st.size, files: 1 });
        }
        largestFiles.push({ path: full, name: entry.name, bytes: st.size, mtimeMs: st.mtimeMs, ext });
        children.push({ name: entry.name, path: full, bytes: st.size, files: 1, kind: 'file', share: 0 });
      } catch {
        // ignore
      }
    }
  }

  largestFiles.sort((a, b) => b.bytes - a.bytes);
  children.sort((a, b) => b.bytes - a.bytes);
  for (const c of children) c.share = totalBytes > 0 ? c.bytes / totalBytes : 0;

  const extensions = [...extMap.entries()]
    .map(([ext, v]) => ({ ext, bytes: v.bytes, files: v.files, share: totalBytes > 0 ? v.bytes / totalBytes : 0 }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 12);

  return {
    root,
    totalBytes,
    totalFiles,
    totalDirs: budget.totalDirs,
    truncated,
    durationMs: Date.now() - startedAt,
    children: children.slice(0, 40),
    largestFiles: largestFiles.slice(0, topFilesLimit),
    extensions,
  };
}

async function computePartialHash(filePath, size) {
  const SAMPLE = 16 * 1024;
  const fh = await fsp.open(filePath, 'r');
  try {
    const hash = crypto.createHash('sha256');
    const headLen = Math.min(SAMPLE, size);
    const headBuf = Buffer.allocUnsafe(headLen);
    await fh.read(headBuf, 0, headLen, 0);
    hash.update(headBuf);
    if (size > SAMPLE * 2) {
      const tailBuf = Buffer.allocUnsafe(SAMPLE);
      await fh.read(tailBuf, 0, SAMPLE, size - SAMPLE);
      hash.update(tailBuf);
    }
    return hash.digest('hex');
  } finally {
    await fh.close();
  }
}

async function computeFullSha256(filePath) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const hash = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(256 * 1024);
    let pos = 0;
    while (true) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (bytesRead <= 0) break;
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
      pos += bytesRead;
    }
    return hash.digest('hex');
  } finally {
    await fh.close();
  }
}

export async function scanDuplicates(rawRoot, options = {}) {
  const startedAt = Date.now();
  const check = validateScanPath(rawRoot);
  if (!check.allowed) throw new Error(check.reason);

  const root = check.normalized;
  const minSizeBytes = Math.max(1024, options.minSizeBytes ?? 1024 * 1024);
  const maxFiles = Math.max(1000, Math.min(options.maxFiles ?? 50_000, 150_000));

  const bySize = new Map();
  let scannedFiles = 0;
  let truncated = false;
  const stack = [root];

  while (stack.length > 0) {
    if (scannedFiles >= maxFiles) {
      truncated = true;
      break;
    }
    const dir = stack.pop();
    let handle;
    try {
      handle = await fsp.opendir(dir);
    } catch {
      continue;
    }
    try {
      for await (const entry of handle) {
        if (scannedFiles >= maxFiles) {
          truncated = true;
          break;
        }
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (SKIP_DUP_DIRS.has(entry.name.toLowerCase())) continue;
          stack.push(full);
        } else if (entry.isFile()) {
          scannedFiles += 1;
          try {
            const st = await fsp.stat(full);
            if (st.size < minSizeBytes) continue;
            const list = bySize.get(st.size);
            if (list) list.push({ path: full, name: entry.name, mtimeMs: st.mtimeMs });
            else bySize.set(st.size, [{ path: full, name: entry.name, mtimeMs: st.mtimeMs }]);
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const sizeCandidates = [...bySize.entries()].filter(([, list]) => list.length >= 2);
  const byPartial = new Map();
  for (const [size, files] of sizeCandidates) {
    for (const f of files) {
      try {
        const ph = `${size}:${await computePartialHash(f.path, size)}`;
        const bucket = byPartial.get(ph);
        if (bucket) bucket.files.push(f);
        else byPartial.set(ph, { size, files: [f] });
      } catch {
        // ignore
      }
    }
  }

  const duplicateGroups = [];
  for (const group of byPartial.values()) {
    if (group.files.length < 2) continue;
    const byFull = new Map();
    for (const f of group.files) {
      try {
        const fullHash = await computeFullSha256(f.path);
        const list = byFull.get(fullHash);
        if (list) list.push(f);
        else byFull.set(fullHash, [f]);
      } catch {
        // ignore
      }
    }
    for (const [hash, matched] of byFull.entries()) {
      if (matched.length < 2) continue;
      matched.sort((a, b) => b.mtimeMs - a.mtimeMs);
      duplicateGroups.push({
        hash,
        size: group.size,
        wastedBytes: group.size * (matched.length - 1),
        files: matched.map((item, idx) => ({ ...item, recommendedKeep: idx === 0 })),
      });
    }
  }

  duplicateGroups.sort((a, b) => b.wastedBytes - a.wastedBytes);
  return {
    root,
    minSizeBytes,
    scannedFiles,
    duplicateGroups: duplicateGroups.slice(0, 100),
    totalWastedBytes: duplicateGroups.reduce((s, g) => s + g.wastedBytes, 0),
    truncated,
    durationMs: Date.now() - startedAt,
  };
}

async function hasParentMarker(parentDir, markers) {
  if (!markers || markers.length === 0) return true;
  for (const m of markers) {
    try {
      await fsp.access(path.join(parentDir, m));
      return true;
    } catch {
      // continue
    }
  }
  return false;
}

async function measureArtifactDir(abs, maxEntries = 30_000) {
  let bytes = 0;
  let files = 0;
  let seen = 0;
  const stack = [abs];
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
        if (seen >= maxEntries) break;
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile()) {
          try {
            const st = await fsp.stat(full);
            bytes += st.size;
            files += 1;
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return { bytes, files };
}

export async function scanDevArtifacts(rawRoot, options = {}) {
  const startedAt = Date.now();
  const check = validateScanPath(rawRoot);
  if (!check.allowed) throw new Error(check.reason);

  const root = check.normalized;
  const maxDepth = Math.max(1, Math.min(options.maxDepth ?? 6, 10));
  const minBytes = Math.max(0, options.minBytes ?? 512 * 1024);
  const artifacts = [];
  let truncated = false;
  let dirsVisited = 0;
  const MAX_DIRS = 12_000;
  const queue = [{ dir: root, depth: 0 }];

  while (queue.length > 0) {
    if (dirsVisited >= MAX_DIRS) {
      truncated = true;
      break;
    }
    const { dir, depth } = queue.shift();
    dirsVisited += 1;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const lower = entry.name.toLowerCase();
      if (lower === '.git' || SKIP_SYSTEM_DIRS.has(lower) || lower === 'windows') continue;
      const full = path.join(dir, entry.name);
      const rule = ARTIFACT_RULES[lower];
      if (rule && (await hasParentMarker(dir, rule.verifyParent))) {
        const measured = await measureArtifactDir(full);
        if (measured.bytes >= minBytes) {
          let mtimeMs = Date.now();
          try {
            mtimeMs = (await fsp.stat(dir)).mtimeMs;
          } catch {
            // fallback
          }
          const staleDays = Math.max(0, Math.floor((Date.now() - mtimeMs) / (24 * 60 * 60 * 1000)));
          artifacts.push({
            path: full,
            projectName: path.basename(dir) || dir,
            projectRoot: dir,
            artifactName: entry.name,
            kind: rule.kind,
            bytes: measured.bytes,
            files: measured.files,
            lastModifiedMs: mtimeMs,
            staleDays,
            rebuildHint: rule.rebuildHint,
          });
        }
        continue;
      }
      if (depth + 1 <= maxDepth) queue.push({ dir: full, depth: depth + 1 });
    }
  }

  artifacts.sort((a, b) => b.bytes - a.bytes);
  return {
    root,
    totalBytes: artifacts.reduce((s, a) => s + a.bytes, 0),
    artifacts: artifacts.slice(0, 120),
    truncated,
    durationMs: Date.now() - startedAt,
  };
}
