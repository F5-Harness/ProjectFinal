# Disk Management with AI Agents — Portable Agent Skill (`disk-management`)

> Một **AI Agent Skill** độc lập, chuẩn mở (`SKILL.md`), không cần cài đặt thư viện ngoài (0 dependencies, chạy thuần trên Node.js >= 22), giúp các hệ thống AI Agent tự phân tích, kiểm toán rủi ro và dọn dẹp ổ đĩa Windows an toàn theo kiến trúc **Multi-Agent**.

---

## 1. Tổng quan giải pháp

Thay vì xây dựng một phần mềm đóng gói cồng kềnh hay phụ thuộc vào một nền tảng cố định, dự án được thiết kế dưới dạng **Portable Agent Skill** (`disk-management-skill/`):
- **Chuẩn `SKILL.md` phổ quát:** dễ dàng tích hợp vào bất kỳ AI Coding Agent hoặc Agent Framework nào đọc chuẩn Agent Skills.
- **Zero-dependency CLI Toolkit:** 3 công cụ dòng lệnh thuần Node.js (`disk-scan.mjs`, `disk-clean.mjs`, `disk-monitor.mjs`) hỗ trợ cả định dạng JSON cho AI Agent lẫn văn bản dễ đọc cho con người.
- **An toàn tuyệt đối:** chặn cứng `C:\Windows\System32` cùng các vùng hệ thống bằng Path Guard, mặc định chỉ đưa vào **Windows Recycle Bin** và ghi đầy đủ **Audit Log**.

---

## 2. Kiến trúc Skill & Luồng Multi-Agent

```text
Yêu cầu người dùng ("Kiểm tra ổ C và dọn phần thừa an toàn")
         │
         ▼
┌──────────────────────────────────────────────────────────┐
│  SKILL.md (Hướng dẫn điều phối & Ràng buộc an toàn)      │
│  └── Lead Orchestrator                                   │
│       ├──(song song)──▶ Scanner Agent                    │
│       │                 └─ disk-scan.mjs (overview,      │
│       │                    cache, tree, duplicates, dev) │
│       ├──(song song)──▶ Risk Analyst Agent               │
│       │                 └─ disk-scan.mjs audit           │
│       │                    (Safe / Review / Protected)   │
│       ▼                                                  │
│       Cleanup Planner Agent                              │
│       ├── Nhóm Safe Cache ──▶ disk-clean.mjs             │
│       │                       auto-clean-safe            │
│       └── Nhóm Review     ──▶ disk-clean.mjs recycle     │
│                               (dry-run → duyệt → confirm)│
└──────────────────────────────────────────────────────────┘
         │
         ▼
[Path Guard] ──▶ [Windows Recycle Bin] ──▶ [audit-log.jsonl]
```

### Tại sao dùng kiến trúc Multi-Agent?
1. **Tách biệt ngữ cảnh (Context Isolation):** Dữ liệu quét ổ đĩa (cache, cây thư mục, nhóm tệp trùng SHA-256, danh sách `node_modules`, audit hệ thống) rất lớn và nhiễu. Mỗi subagent lọc dữ liệu thô trong context riêng và chỉ trả kết quả cô đọng cho Lead Orchestrator.
2. **Thực thi song song (Parallelism):** **Scanner Agent** và **Risk Analyst Agent** chạy đồng thời, rút ngắn thời gian điều tra toàn đĩa.
3. **Kiểm tra chéo (Maker–Checker):** Tách bạch *người đo đạc* (Scanner) → *người phản biện rủi ro* (Risk Analyst) → *người lập kế hoạch dọn* (Cleanup Planner), giảm tối đa rủi ro đề xuất xóa nhầm.
4. **Minh bạch (Observability):** Người dùng thấy rõ số liệu thật, lý do phân loại rủi ro và kết quả dry-run trước khi đồng ý dọn các mục cần xem xét.

---

## 3. Bộ công cụ tích hợp trong Skill

| Script | Vai trò | Lệnh hỗ trợ |
|---|---|---|
| `scripts/disk-scan.mjs` | Quét & phân tích **chỉ đọc** | `overview`, `cache-scan`, `audit`, `tree`, `duplicates` (SHA-256 3 tầng), `dev-artifacts` (`node_modules`, `.venv`, `target`, `dist`, `.next`...) |
| `scripts/disk-clean.mjs` | Dọn dẹp an toàn qua **Recycle Bin** | `auto-clean-safe` (chỉ nhóm Windows Cache `Safe`), `recycle` (mặc định dry-run, chỉ thực thi khi có `--confirm`), `history` |
| `scripts/disk-monitor.mjs` | Giám sát ngưỡng dung lượng định kỳ | `check` (cảnh báo `warning`/`critical` theo % và GB, tùy chọn `--auto-clean-safe`) |

---

## 4. Chính sách an toàn (5 lớp bảo vệ)

1. **Cấm lệnh xóa shell trực tiếp:** Skill cấm AI Agent gọi `Remove-Item`, `rm`, `del`, `rmdir`, `Clear-RecycleBin`; mọi thao tác bắt buộc đi qua `disk-clean.mjs`.
2. **Path Guard chặn cứng vùng hệ thống:** Từ chối tuyệt đối `C:\Windows\System32`, `C:\Windows` (chỉ trừ 2 thư mục cache con hợp lệ), `Program Files`, `Program Files (x86)`, `$Recycle.Bin`, `System Volume Information`, `Boot`, `Recovery`, thư mục gốc ổ đĩa/user, đường dẫn UNC và **Symlink/Junction**.
3. **Phân tách quyền tự động dọn (Auto-Clean) vs Duyệt tay:**
   - `auto-clean-safe` **chỉ** xử lý các vùng Windows Cache có `risk === 'safe'` (tự tái tạo khi ứng dụng chạy lại), bỏ qua mọi mục `caution` và không nhận đường dẫn tùy ý.
   - Mọi mục `caution`, tệp trùng lặp, Dev Artifacts và tệp cá nhân đều bắt buộc chạy `recycle` ở chế độ **Dry-Run** trước và chỉ thực thi khi người dùng xác nhận (`--confirm`).
4. **Windows Recycle Bin (khôi phục được):** Chuyển tệp vào Thùng rác Windows qua `.NET Microsoft.VisualBasic.FileIO.FileSystem` (truyền dữ liệu qua stdin JSON, chống shell injection).
5. **Audit Log bất biến:** Ghi lại mọi lần dọn (thời gian, hành động, dung lượng thu hồi, kết quả từng đường dẫn) vào `%USERPROFILE%\.disk-management-skill\audit-log.jsonl`.

---

## 5. Cách sử dụng & Kiểm thử

- **Cài đặt:** Copy thư mục `disk-management-skill/` vào thư mục `skills/` của AI Agent hỗ trợ chuẩn `SKILL.md` (yêu cầu Windows + Node.js >= 22, **không cần `npm install`**).
- **Chạy bộ kiểm thử tự động (Node native test runner):**
  ```powershell
  cd disk-management-skill
  node --test tests/skill.test.mjs
  ```
- **Chạy thử trực tiếp từ terminal:**
  ```powershell
  node scripts/disk-scan.mjs overview
  node scripts/disk-scan.mjs cache-scan --drive C:
  node scripts/disk-clean.mjs auto-clean-safe --dry-run
  node scripts/disk-monitor.mjs check
  ```
