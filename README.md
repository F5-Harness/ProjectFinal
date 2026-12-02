# `disk-management` — Portable AI Agent Skill

Một **Agent Skill** chuẩn mở (`SKILL.md` + bộ CLI Node.js 0 dependency ngoài) dành cho Windows giúp các AI Coding Agent quản lý ổ đĩa, kiểm toán dung lượng, tìm tệp trùng lặp/Dev Artifacts và dọn dẹp an toàn theo mô hình **Multi-Agent**.

## Cấu trúc Skill

```text
disk-management-skill/
├── SKILL.md                             # Khai báo skill chuẩn & hướng dẫn vận hành cho AI Agent
├── references/
│   ├── safety-policy.md                 # Chính sách an toàn 5 lớp, Path Guard, Recycle Bin
│   └── multi-agent-workflow.md          # Kiến trúc Multi-Agent & prompt mẫu cho từng vai trò
├── scripts/
│   ├── disk-scan.mjs                    # CLI chỉ đọc: overview, cache-scan, audit, tree, duplicates, dev-artifacts
│   ├── disk-clean.mjs                   # CLI dọn an toàn: auto-clean-safe, recycle (dry-run/confirm), history
│   ├── disk-monitor.mjs                 # CLI giám sát ngưỡng ổ đĩa định kỳ
│   └── lib/                             # Module lõi thuần Node.js (0 npm install)
│       ├── catalog.js, audit.js, plan.js, history.js, LICENSE
│       ├── path-guard.mjs               # Chặn cứng C:\Windows\System32, Program Files, symlinks
│       ├── recycle-bin.mjs              # Chuyển tệp vào Windows Recycle Bin
│       ├── analyzers.mjs                # Quét cây thư mục, SHA-256 duplicates, Dev Artifacts
│       └── audit-log.mjs                # Nhật ký kiểm toán JSONL
├── tests/
│   └── skill.test.mjs                   # Kiểm thử tự động bằng Node test runner (`node --test`)
└── SUMMARY.md                           # Bản tóm tắt dự án để chia sẻ cho nhóm
```

## Yêu cầu môi trường
- **Hệ điều hành:** Windows 10 / 11
- **Runtime:** Node.js `>= 22` (không cần `npm install`, 0 thư viện ngoài)

## Cài đặt vào AI Agent của bạn
Copy thư mục `disk-management-skill/` vào thư mục `skills/` của công cụ AI Agent hỗ trợ chuẩn `SKILL.md` (ví dụ `.agents/skills/disk-management`, `.claude/skills/disk-management`, `.cursor/skills/disk-management`, hoặc bất kỳ agent framework nào đọc `SKILL.md`).

## Ví dụ chạy thử CLI trực tiếp

```powershell
# 1. Xem tổng quan các ổ đĩa & vùng cache
node scripts/disk-scan.mjs overview

# 2. Quét dung lượng Windows Cache trên ổ C:
node scripts/disk-scan.mjs cache-scan --drive C:

# 3. Tìm tệp trùng lặp SHA-256 trong Downloads
node scripts/disk-scan.mjs duplicates --path "$env:USERPROFILE\Downloads" --min-mb 1

# 4. Tìm Dev Artifacts (node_modules, .venv, dist, target...)
node scripts/disk-scan.mjs dev-artifacts --path "C:\Projects"

# 5. Tự động dọn các vùng Cache nhãn Safe (chạy thử trước với --dry-run)
node scripts/disk-clean.mjs auto-clean-safe --dry-run
node scripts/disk-clean.mjs auto-clean-safe

# 6. Kiểm tra ngưỡng ổ đĩa định kỳ
node scripts/disk-monitor.mjs check --warn-pct 15 --crit-pct 8 --min-gb 20

# 7. Chạy bộ kiểm thử tự động
node --test tests/skill.test.mjs
```
