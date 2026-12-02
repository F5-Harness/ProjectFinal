import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROTECTED_ROOT_SEGMENTS = [
  'windows',
  'program files',
  'program files (x86)',
  'system volume information',
  '$recycle.bin',
  '$windows.~bt',
  '$windows.~ws',
  'recovery',
  'boot',
  'efi',
  'perflogs',
  'msocache',
];

const PROTECTED_SUBPATHS = [
  'programdata\\microsoft\\windows',
  'programdata\\microsoft\\windows defender',
  'programdata\\microsoft\\crypto',
  'programdata\\package cache',
];

function normalizeWin(p) {
  return path.resolve(p).replace(/\//g, '\\').replace(/\\+$/, '');
}

function isDriveRoot(norm) {
  return /^[a-zA-Z]:$/.test(norm) || /^[a-zA-Z]:\\$/.test(norm);
}

function validateStringsOnly(normalized) {
  const lower = normalized.toLowerCase();
  if (isDriveRoot(normalized)) {
    return { allowed: false, normalized, reason: 'Không được phép thao tác trực tiếp trên thư mục gốc ổ đĩa.' };
  }
  const withoutDrive = lower.replace(/^[a-z]:\\/, '');
  const firstSegment = withoutDrive.split('\\')[0] ?? '';
  if (PROTECTED_ROOT_SEGMENTS.includes(firstSegment) && !withoutDrive.startsWith('windows\\temp')) {
    return { allowed: false, normalized, reason: `Thư mục hệ thống "${firstSegment}" bị khóa bảo vệ.` };
  }
  return { allowed: true, normalized };
}

/**
 * Hard Path Guard: blocks Windows system directories (including System32),
 * Program Files, drive/user roots, UNC paths, and symlink/junction escapes.
 */
export function validateCleanupPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.trim() === '') {
    return { allowed: false, normalized: '', reason: 'Đường dẫn rỗng.' };
  }

  const normalized = normalizeWin(rawPath);
  const lower = normalized.toLowerCase();

  if (isDriveRoot(normalized)) {
    return { allowed: false, normalized, reason: 'Không được phép thao tác trực tiếp trên thư mục gốc ổ đĩa.' };
  }

  if (normalized.startsWith('\\\\')) {
    return { allowed: false, normalized, reason: 'Không cho phép thao tác trên đường dẫn mạng UNC hoặc device path.' };
  }

  const homeNorm = normalizeWin(os.homedir()).toLowerCase();
  const usersDir = path.dirname(homeNorm).toLowerCase();
  if (lower === homeNorm || lower === usersDir) {
    return { allowed: false, normalized, reason: 'Không được phép xóa thư mục gốc người dùng.' };
  }

  const withoutDrive = lower.replace(/^[a-z]:\\/, '');
  const firstSegment = withoutDrive.split('\\')[0] ?? '';

  if (firstSegment === 'windows') {
    const isWinTempChild =
      withoutDrive.startsWith('windows\\temp\\') ||
      withoutDrive === 'windows\\temp' ||
      withoutDrive.startsWith('windows\\softwaredistribution\\download\\');
    if (!isWinTempChild) {
      return {
        allowed: false,
        normalized,
        reason: 'Vùng hệ thống Windows được bảo vệ cứng (Protected OS Path).',
      };
    }
  } else if (PROTECTED_ROOT_SEGMENTS.includes(firstSegment)) {
    return {
      allowed: false,
      normalized,
      reason: `Thư mục hệ thống "${firstSegment}" nằm trong danh sách bảo vệ cứng.`,
    };
  }

  for (const sub of PROTECTED_SUBPATHS) {
    if (withoutDrive === sub || withoutDrive.startsWith(`${sub}\\`)) {
      return {
        allowed: false,
        normalized,
        reason: `Đường dẫn hệ thống "${sub}" được bảo vệ cứng.`,
      };
    }
  }

  try {
    const lstat = fs.lstatSync(normalized);
    if (lstat.isSymbolicLink()) {
      return {
        allowed: false,
        normalized,
        reason: 'Chặn thao tác trên Symbolic Link / Junction để tránh xóa ngoài phạm vi.',
      };
    }
    const real = normalizeWin(fs.realpathSync(normalized));
    if (real.toLowerCase() !== lower) {
      const checkReal = validateStringsOnly(real);
      if (!checkReal.allowed) {
        return {
          allowed: false,
          normalized,
          reason: `Đường dẫn thật (${real}) nằm trong vùng cấm: ${checkReal.reason}`,
        };
      }
    }
  } catch {
    // Path may not exist; string checks already ran
  }

  return { allowed: true, normalized };
}

export function validateScanPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.trim() === '') {
    return { allowed: false, normalized: '', reason: 'Đường dẫn quét rỗng.' };
  }
  const trimmed = rawPath.trim();
  const normalized = /^[a-zA-Z]:\\?$/.test(trimmed)
    ? `${trimmed[0].toUpperCase()}:\\`
    : path.resolve(trimmed);

  if (normalized.startsWith('\\\\?\\') || normalized.startsWith('\\\\.\\')) {
    return { allowed: false, normalized, reason: 'Không hỗ trợ quét raw device path.' };
  }
  if (!fs.existsSync(normalized)) {
    return { allowed: false, normalized, reason: `Đường dẫn không tồn tại: ${normalized}` };
  }
  return { allowed: true, normalized };
}
