#!/usr/bin/env node
/**
 * Safe Disk Cleanup CLI for the `disk-management` Agent Skill.
 *
 * All operations enforce:
 *   1. Hard Path Guard (blocks C:\Windows\System32, Program Files, drive roots, symlinks).
 *   2. Windows Recycle Bin (recoverable, never permanent deletion).
 *   3. Append-only Audit Log JSONL.
 *
 * Commands:
 *   auto-clean-safe [--drive C:] [--ids a,b] [--dry-run] [--json]
 *     -> Only touches known-SAFE Windows cache targets (`risk === 'safe'`).
 *   recycle --paths <p1;p2;...> [--confirm] [--json]
 *     -> Without `--confirm`, runs strictly as a dry-run preview.
 *   history [--limit 20] [--json]
 */

import crypto from 'node:crypto';
import path from 'node:path';
import { scan } from './lib/catalog.js';
import { invalidateAudit } from './lib/audit.js';
import { formatBytes } from './lib/analyzers.mjs';
import { appendAuditRecord, readAuditRecords } from './lib/audit-log.mjs';
import { moveToRecycleBin } from './lib/recycle-bin.mjs';

function parseArgs(argv) {
  const cmd = argv[0] || 'history';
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

function emit(asJson, payload, text) {
  console.log(asJson ? JSON.stringify(payload, null, 2) : text);
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const asJson = Boolean(flags.json);

  if (cmd === 'auto-clean-safe') {
    const dryRun = Boolean(flags['dry-run']);
    const drive = typeof flags.drive === 'string' ? flags.drive : undefined;
    const requestedIds =
      typeof flags.ids === 'string'
        ? flags.ids.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;

    const scanned = await scan(requestedIds, drive);
    const skippedNonSafe = [];
    const safeTargets = [];

    for (const t of scanned) {
      if (t.risk !== 'safe') {
        if (requestedIds?.includes(t.id)) skippedNonSafe.push(t.id);
        continue;
      }
      if (t.bytes > 0 && t.paths.length > 0) safeTargets.push(t);
    }

    const requests = [];
    for (const target of safeTargets) {
      for (const p of target.paths) {
        requests.push({
          path: p,
          mode: 'contents',
          minAgeDays: target.minAgeDays ?? 0,
          targetId: target.id,
        });
      }
    }

    const outcomes = await moveToRecycleBin(requests, { dryRun });
    const bytesReclaimed = outcomes.reduce((s, o) => s + o.bytesReclaimed, 0);
    const itemsMoved = outcomes.reduce((s, o) => s + o.itemsMoved, 0);
    const failedCount = outcomes.filter((o) => !o.ok).length;
    const targetsCleaned = safeTargets.map((t) => t.id);

    const summary = {
      action: 'auto-clean-safe',
      dryRun,
      destination: 'windows-recycle-bin',
      targetsCleaned,
      skippedNonSafe,
      bytesReclaimed,
      itemsMoved,
      failedCount,
      outcomes,
    };

    if (!dryRun && targetsCleaned.length > 0) {
      invalidateAudit();
      appendAuditRecord({
        id: `audit-${crypto.randomUUID().slice(0, 8)}`,
        at: new Date().toISOString(),
        action: 'auto-clean-safe',
        destination: 'windows-recycle-bin',
        targetsCleaned,
        bytesReclaimed,
        itemsMoved,
        failedCount,
        outcomes,
      });
    }

    const text = [
      dryRun
        ? `=== DRY-RUN AUTO-CLEAN SAFE (CHƯA CHUYỂN TỆP) ===`
        : `=== HOÀN TẤT AUTO-CLEAN SAFE → WINDOWS RECYCLE BIN ===`,
      `Vùng Safe xử lý (${targetsCleaned.length}): ${targetsCleaned.join(', ') || '(không có)'}`,
      `Tổng dung lượng: ${formatBytes(bytesReclaimed)} (${itemsMoved} mục)${failedCount > 0 ? ` · ${failedCount} lỗi/khóa` : ''}`,
      skippedNonSafe.length > 0
        ? `Đã bỏ qua mục không phải Safe (cần người dùng duyệt riêng): ${skippedNonSafe.join(', ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    emit(asJson, summary, text);
    return;
  }

  if (cmd === 'recycle') {
    const rawPaths = typeof flags.paths === 'string' ? flags.paths : '';
    const paths = rawPaths
      .split(/[;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (paths.length === 0) {
      throw new Error('Thiếu tham số --paths "<đường dẫn 1>;<đường dẫn 2>".');
    }

    const confirm = Boolean(flags.confirm);
    const dryRun = !confirm;
    const outcomes = await moveToRecycleBin(
      paths.map((p) => ({ path: p, mode: 'entry' })),
      { dryRun },
    );

    const blocked = outcomes.filter((o) => o.blocked);
    const bytesReclaimed = outcomes.reduce((s, o) => s + o.bytesReclaimed, 0);
    const itemsMoved = outcomes.reduce((s, o) => s + o.itemsMoved, 0);
    const failedCount = outcomes.filter((o) => !o.ok).length;

    const payload = {
      action: 'recycle',
      dryRun,
      destination: 'windows-recycle-bin',
      requestedCount: paths.length,
      blockedCount: blocked.length,
      bytesReclaimed,
      itemsMoved,
      failedCount,
      outcomes,
    };

    if (!dryRun && itemsMoved > 0) {
      invalidateAudit();
      appendAuditRecord({
        id: `audit-${crypto.randomUUID().slice(0, 8)}`,
        at: new Date().toISOString(),
        action: 'recycle',
        destination: 'windows-recycle-bin',
        requestedCount: paths.length,
        bytesReclaimed,
        itemsMoved,
        failedCount,
        outcomes: outcomes.map((o) => ({ ...o, name: path.basename(o.path) })),
      });
    }

    const text = [
      dryRun
        ? '=== DRY-RUN RECYCLE (THÊM --confirm SAU KHI NGƯỜI DÙNG DUYỆT) ==='
        : '=== ĐÃ CHUYỂN VÀO WINDOWS RECYCLE BIN ===',
      `Ước tính/Thực tế: ${formatBytes(bytesReclaimed)} · ${itemsMoved} mục · Bị chặn Path Guard: ${blocked.length}`,
      ...outcomes.map((o) =>
        o.blocked
          ? `- [BLOCKED] ${o.path} — ${o.error}`
          : o.ok
            ? `- [OK] ${o.path} (${formatBytes(o.bytesReclaimed)})`
            : `- [FAIL] ${o.path} — ${o.error}`,
      ),
    ].join('\n');

    emit(asJson, payload, text);
    return;
  }

  if (cmd === 'history') {
    const limit = flags.limit ? Math.max(1, Number(flags.limit)) : 20;
    const records = readAuditRecords(limit);
    const text =
      records.length === 0
        ? 'Chưa có lịch sử dọn dẹp nào.'
        : [
            `=== NHẬT KÝ KIỂM TOÁN (${records.length} lần gần nhất) ===`,
            ...records.map(
              (r) => `- [${r.at}] ${r.action} → ${r.destination}: ${formatBytes(r.bytesReclaimed)} (${r.itemsMoved} mục)`,
            ),
          ].join('\n');
    emit(asJson, { records }, text);
    return;
  }

  throw new Error(`Lệnh không hợp lệ: ${cmd}. Hỗ trợ: auto-clean-safe, recycle, history.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
