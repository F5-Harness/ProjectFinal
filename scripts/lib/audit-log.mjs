import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getAuditLogFile(env = process.env) {
  const base =
    typeof env.DISK_SKILL_DATA_DIR === 'string' && env.DISK_SKILL_DATA_DIR.trim() !== ''
      ? env.DISK_SKILL_DATA_DIR.trim()
      : path.join(os.homedir(), '.disk-management-skill');
  fs.mkdirSync(base, { recursive: true });
  return path.join(base, 'audit-log.jsonl');
}

export function appendAuditRecord(record, env = process.env) {
  const file = getAuditLogFile(env);
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
  return file;
}

export function readAuditRecords(limit = 30, env = process.env) {
  const file = getAuditLogFile(env);
  if (!fs.existsSync(file)) return [];
  const lines = fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '');
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i -= 1) {
    try {
      out.push(JSON.parse(lines[i]));
    } catch {
      // skip corrupt line
    }
  }
  return out;
}
