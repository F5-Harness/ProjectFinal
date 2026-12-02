#!/usr/bin/env node
/**
 * Scheduled Disk Monitor CLI for the `disk-management` Agent Skill.
 *
 * Usage:
 *   node scripts/disk-monitor.mjs check [--warn-pct 15] [--crit-pct 8] [--min-gb 20] [--auto-clean-safe] [--json]
 */

import { drives, scan } from './lib/catalog.js';
import { formatBytes } from './lib/analyzers.mjs';
import { appendAuditRecord } from './lib/audit-log.mjs';
import { moveToRecycleBin } from './lib/recycle-bin.mjs';
import crypto from 'node:crypto';

function parseArgs(argv) {
  const cmd = argv[0] || 'check';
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

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if (cmd !== 'check') {
    throw new Error(`Lệnh không hợp lệ: ${cmd}. Hỗ trợ: check.`);
  }

  const warnPct = flags['warn-pct'] ? Number(flags['warn-pct']) : 15;
  const critPct = flags['crit-pct'] ? Number(flags['crit-pct']) : 8;
  const minGb = flags['min-gb'] ? Number(flags['min-gb']) : 20;
  const autoCleanSafe = Boolean(flags['auto-clean-safe']);
  const asJson = Boolean(flags.json);

  const driveList = drives();
  const alerts = [];

  for (const d of driveList) {
    const freePct = d.total > 0 ? (d.free / d.total) * 100 : 100;
    const freeGb = d.free / 1024 ** 3;
    let severity = null;
    if (freePct <= critPct || freeGb <= minGb / 2) severity = 'critical';
    else if (freePct <= warnPct || freeGb <= minGb) severity = 'warning';

    if (severity) {
      alerts.push({
        drive: d.root,
        severity,
        freeBytes: d.free,
        totalBytes: d.total,
        freePercent: Number(freePct.toFixed(1)),
        message: `Ổ ${d.root} còn trống ${freeGb.toFixed(1)} GB (${freePct.toFixed(1)}%).`,
      });
    }
  }

  const autoCleanRuns = [];
  if (autoCleanSafe && alerts.length > 0) {
    for (const alert of alerts) {
      const drv = alert.drive.slice(0, 2);
      const scanned = await scan(undefined, drv);
      const safeTargets = scanned.filter((t) => t.risk === 'safe' && t.bytes > 0 && t.paths.length > 0);
      const reqs = safeTargets.flatMap((t) =>
        t.paths.map((p) => ({ path: p, mode: 'contents', minAgeDays: t.minAgeDays ?? 0 })),
      );
      if (reqs.length === 0) continue;
      const outcomes = await moveToRecycleBin(reqs, { dryRun: false });
      const bytesReclaimed = outcomes.reduce((s, o) => s + o.bytesReclaimed, 0);
      const itemsMoved = outcomes.reduce((s, o) => s + o.itemsMoved, 0);
      const entry = {
        id: `audit-${crypto.randomUUID().slice(0, 8)}`,
        at: new Date().toISOString(),
        action: 'monitor-auto-clean-safe',
        drive: alert.drive,
        destination: 'windows-recycle-bin',
        targetsCleaned: safeTargets.map((t) => t.id),
        bytesReclaimed,
        itemsMoved,
      };
      appendAuditRecord(entry);
      autoCleanRuns.push(entry);
    }
  }

  const payload = {
    checkedAt: new Date().toISOString(),
    thresholds: { warnPct, critPct, minGb },
    drives: driveList,
    alerts,
    autoCleanRuns,
  };

  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    const lines = [
      `=== GIÁM SÁT Ổ ĐĨA (${payload.checkedAt}) ===`,
      ...driveList.map((d) => {
        const pct = d.total > 0 ? ((d.free / d.total) * 100).toFixed(1) : '0';
        return `- ${d.root}: còn trống ${formatBytes(d.free)} / ${formatBytes(d.total)} (${pct}%)`;
      }),
      '',
      alerts.length === 0
        ? 'Trạng thái: Tất cả ổ đĩa đều nằm trong ngưỡng an toàn.'
        : `CẢNH BÁO (${alerts.length}):\n` + alerts.map((a) => `- [${a.severity.toUpperCase()}] ${a.message}`).join('\n'),
      ...autoCleanRuns.map(
        (r) => `→ Đã tự động dọn Cache Safe trên ${r.drive} vào Recycle Bin: thu hồi ${formatBytes(r.bytesReclaimed)} (${r.itemsMoved} mục).`,
      ),
    ];
    console.log(lines.join('\n'));
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
