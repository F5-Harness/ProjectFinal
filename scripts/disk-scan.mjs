#!/usr/bin/env node
/**
 * Read-only Windows Disk Scanner CLI for the `disk-management` Agent Skill.
 *
 * Commands:
 *   overview
 *   cache-scan [--drive C:] [--ids a,b]
 *   audit [--force]
 *   tree --path <dir> [--max-entries 60000]
 *   duplicates --path <dir> [--min-mb 1]
 *   dev-artifacts --path <dir> [--max-depth 6] [--min-mb 0.5]
 * Add `--json` to emit machine-readable JSON for AI agent consumption.
 */

import { drives, resolveTargets, scan } from './lib/catalog.js';
import { audit } from './lib/audit.js';
import {
  formatBytes,
  scanDevArtifacts,
  scanDirectoryTree,
  scanDuplicates,
} from './lib/analyzers.mjs';

function parseArgs(argv) {
  const cmd = argv[0] || 'overview';
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    }
  }
  return { cmd, flags };
}

function printOutput(asJson, payload, humanText) {
  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(humanText);
  }
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const asJson = Boolean(flags.json);

  if (cmd === 'overview') {
    const driveList = drives();
    const targets = resolveTargets(undefined, typeof flags.drive === 'string' ? flags.drive : undefined);
    const text = [
      '=== Ổ ĐĨA HIỆN CÓ ===',
      ...driveList.map((d) => {
        const pct = d.total > 0 ? ((d.used / d.total) * 100).toFixed(1) : '0';
        return `- ${d.root}: đã dùng ${formatBytes(d.used)} / ${formatBytes(d.total)} (${pct}%), còn trống ${formatBytes(d.free)}`;
      }),
      '',
      `=== VÙNG WINDOWS CACHE (${targets.length}) ===`,
      ...targets.map((t) => `- ${t.id} [${t.risk}/${t.group}] (${t.paths.length} đường dẫn, minAge=${t.minAgeDays}d)`),
    ].join('\n');
    printOutput(asJson, { drives: driveList, targets }, text);
    return;
  }

  if (cmd === 'cache-scan') {
    const ids = typeof flags.ids === 'string' ? flags.ids.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const drive = typeof flags.drive === 'string' ? flags.drive : undefined;
    const measured = await scan(ids, drive);
    const nonEmpty = measured.filter((t) => t.bytes > 0 || t.totalBytes > 0).sort((a, b) => b.bytes - a.bytes);
    const safeTotal = nonEmpty.filter((t) => t.risk === 'safe').reduce((s, t) => s + t.bytes, 0);
    const cautionTotal = nonEmpty.filter((t) => t.risk !== 'safe').reduce((s, t) => s + t.bytes, 0);
    const text = [
      `=== KẾT QUẢ QUÉT WINDOWS CACHE ===`,
      `Nhóm Safe (tự dọn được):    ${formatBytes(safeTotal)}`,
      `Nhóm Caution (cần xem xét): ${formatBytes(cautionTotal)}`,
      '',
      ...nonEmpty.map(
        (t) =>
          `- ${t.id} [${t.risk}]: thu hồi ${formatBytes(t.bytes)} (${t.files} tệp), tổng thư mục ${formatBytes(t.totalBytes)}`,
      ),
    ].join('\n');
    printOutput(asJson, { safeTotal, cautionTotal, targets: nonEmpty }, text);
    return;
  }

  if (cmd === 'audit') {
    const res = await audit({ force: Boolean(flags.force) });
    const text = [
      '=== KIỂM TOÁN VÙNG KHÔNG DỌN TỰ ĐỘNG (DISK AUDIT) ===',
      ...(res.areas || []).map((a) => `- ${a.label}: ${formatBytes(a.bytes)} (${a.files} tệp) — ${a.why}`),
      '',
      '=== ỨNG DỤNG CHIẾM NHIỀU DUNG LƯỢNG NHẤT ===',
      ...(res.largestApps || []).slice(0, 12).map((a) => `- ${a.scope}/${a.name}: ${formatBytes(a.bytes)}`),
    ].join('\n');
    printOutput(asJson, res, text);
    return;
  }

  if (cmd === 'tree') {
    if (typeof flags.path !== 'string') throw new Error('Thiếu tham số --path <thư mục>.');
    const maxEntries = flags['max-entries'] ? Number(flags['max-entries']) : 60_000;
    const res = await scanDirectoryTree(flags.path, { maxEntries });
    const text = [
      `=== PHÂN TÍCH THƯ MỤC: ${res.root} ===`,
      `Tổng: ${formatBytes(res.totalBytes)} · ${res.totalFiles} tệp · ${res.totalDirs} thư mục (${(res.durationMs / 1000).toFixed(1)}s)`,
      '',
      'Mục con lớn nhất:',
      ...res.children.slice(0, 15).map((c) => `- [${c.kind}] ${c.name}: ${formatBytes(c.bytes)} (${(c.share * 100).toFixed(1)}%)`),
      '',
      'Top tệp lớn nhất:',
      ...res.largestFiles.slice(0, 10).map((f) => `- ${formatBytes(f.bytes)} | ${f.path}`),
    ].join('\n');
    printOutput(asJson, res, text);
    return;
  }

  if (cmd === 'duplicates') {
    if (typeof flags.path !== 'string') throw new Error('Thiếu tham số --path <thư mục>.');
    const minMb = flags['min-mb'] ? Number(flags['min-mb']) : 1;
    const res = await scanDuplicates(flags.path, { minSizeBytes: Math.max(0.001, minMb) * 1024 * 1024 });
    const text = [
      `=== TỆP TRÙNG LẶP (SHA-256): ${res.root} ===`,
      `Đã quét: ${res.scannedFiles} tệp · Nhóm trùng: ${res.duplicateGroups.length} · Lãng phí: ${formatBytes(res.totalWastedBytes)}`,
      '',
      ...res.duplicateGroups.slice(0, 20).flatMap((g, idx) => [
        `${idx + 1}. ${formatBytes(g.size)} × ${g.files.length} bản (lãng phí ${formatBytes(g.wastedBytes)}):`,
        ...g.files.map((f) => `   ${f.recommendedKeep ? '[GIỮ]  ' : '[TRÙNG]'} ${f.path}`),
      ]),
    ].join('\n');
    printOutput(asJson, res, text);
    return;
  }

  if (cmd === 'dev-artifacts') {
    if (typeof flags.path !== 'string') throw new Error('Thiếu tham số --path <thư mục>.');
    const maxDepth = flags['max-depth'] ? Number(flags['max-depth']) : 6;
    const minMb = flags['min-mb'] ? Number(flags['min-mb']) : 0.5;
    const res = await scanDevArtifacts(flags.path, { maxDepth, minBytes: Math.max(0, minMb) * 1024 * 1024 });
    const text = [
      `=== DEV ARTIFACTS: ${res.root} ===`,
      `Tìm thấy: ${res.artifacts.length} thư mục · Tổng: ${formatBytes(res.totalBytes)}`,
      '',
      ...res.artifacts.slice(0, 25).map(
        (a) => `- ${formatBytes(a.bytes)} | ${a.projectName}/${a.artifactName} (${a.staleDays} ngày chưa sửa) | ${a.path}`,
      ),
    ].join('\n');
    printOutput(asJson, res, text);
    return;
  }

  throw new Error(`Lệnh không hợp lệ: ${cmd}. Hỗ trợ: overview, cache-scan, audit, tree, duplicates, dev-artifacts.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
