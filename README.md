# LexisEdu LMS — Hệ thống Quản lý Đào tạo Trung tâm Tiếng Anh

Ứng dụng Web quản lý đào tạo **LexisEdu LMS** được xây dựng hoàn chỉnh theo kiến trúc **3 Lớp (GUI → BLL & Domain → DAL)**, áp dụng nguyên lý **OOP, SOLID**, 2 Design Patterns thuộc 2 nhóm khác nhau (**GoF Adapter** & **GoF Observer**), giao dịch **Unit of Work (ACID)** và chế độ bảo vệ dữ liệu **`2 – 2 – 8 – 2`** trên chuẩn 14 bảng **T01–T14** tương thích Supabase.

> **Trạng thái hiện tại (Đầy đủ 20 chức năng Vòng 1 + Vòng 2):** Toàn bộ 20 màn hình `F1.1.1 – F1.5.5` vận hành trên **dữ liệu Mock JSON chuẩn Supabase** (83+ bản ghi / 14 bảng `T01–T14`, tự động lưu vào `localStorage`), đăng nhập bằng **số điện thoại** và ánh xạ thống nhất sang email nội bộ `<SĐT>@noreply.internal` (từ `APP_CONFIG.supabase.syntheticEmail`) + `auth_uid` để sẵn sàng chuyển sang cơ chế Supabase Auth khi deploy.

---

## 1. Hướng dẫn chạy nhanh (Clean-room Setup)

Do ứng dụng dùng **ES Modules (`type="module"`)**, chạy qua HTTP Server nội bộ thay vì mở trực tiếp `file://`:

```powershell
cd "c:\Dev project on-board\web\LTHDT"
python -m http.server 8080
```
Sau đó mở trình duyệt tại: `http://localhost:8080/`

---

## 2. Tài khoản Demo đăng nhập bằng Số điện thoại (Mật khẩu chung: `Lexis@123456`)

| Vai trò | Họ và tên | Số điện thoại đăng nhập | Email định danh Supabase Auth | Trang mặc định (LSP) |
| :--- | :--- | :--- | :--- | :--- |
| **Admin (AD)** | Nguyễn Minh Anh | `0901234001` | `0901234001@noreply.internal` | `pages/f1.2.1-courses.html` |
| **Giảng viên (GV)** | Trần Thu Hà | `0901234011` | `0901234011@noreply.internal` | `pages/f1.2.2-classes.html` |
| **Học viên (HV)** | Lê Hoàng Nam | `0987654001` | `0987654001@noreply.internal` | `pages/f1.2.3-enrollments.html` |

*Tại màn hình đăng nhập `index.html`, có sẵn 3 nút **Chọn nhanh AD / GV / HV** và nút **Reset Mock** trên thanh điều hướng để khôi phục dữ liệu mẫu bất kỳ lúc nào.*

---

## 3. Phạm vi Chức năng đã Triển khai (20 / 20 Màn hình Stitch)

- **Nhánh F1.1 — Xác thực & Tài khoản:** `index.html` (`F1.1.1` hết hạn phiên 120 phút), `f1.1.2-users.html` (`F1.1.2` + nút tự sinh Gmail cấu trúc Supabase), `f1.1.3-profile.html` (`F1.1.3`).
- **Nhánh F1.2 — Khóa học, Lớp học & Ghi danh:** `f1.2.1-courses.html`, `f1.2.2-classes.html`, `f1.2.3-enrollments.html` (ghi danh ACID + `C*` tự động vào `T14`).
- **Nhánh F1.3 — Nội dung & Tiến độ:** `f1.3.1-lessons.html` (xóa có điều kiện `T05` kèm CASCADE `T06`), `f1.3.2-curriculum.html`, `f1.3.3-progress.html`.
- **Nhánh F1.4 — Đánh giá 4 Kỹ năng, Phòng thi & Chứng chỉ:**
  - `f1.4.1-assessments.html` (cấu hình kết quả 4 kỹ năng, ngưỡng rời tab, cờ **Kỳ thi cuối kỳ duy nhất** + `C*`),
  - `f1.4.2-homework.html` (nháp, nộp, cập nhật trước khi chấm),
  - `f1.4.3-exam.html` (phòng thi toàn màn hình, đếm ngược, ghi log `T10` append-only vượt ngưỡng tự nộp, **thu âm Micro trực tiếp trên trình duyệt** hoặc mẫu demo WAV cho phần Speaking),
  - `f1.4.4-grading.html` (nghe lại audio Speaking, chấm 4 kỹ năng `T11` tăng `revision_count` + `C*`),
  - `f1.4.5-discussions.html` (hỏi đáp 1–1 `CR` chỉ mở khi `GRADED` + `C*`),
  - `f1.4.6-certificates.html` (**chỉ Admin** xét cấp dựa trên **điểm kỳ thi cuối kỳ duy nhất** ≥ `min_score` & thu hồi chứng chỉ Snapshot `T13`).
- **Nhánh F1.5 — Thông báo & Báo cáo:**
  - `f1.5.1-notifications.html` (xóa `T14` theo RLS: HV chỉ xóa tin nhận, GV chỉ xóa tin mình gửi, AD quản trị toàn bộ),
  - `f1.5.2-gradebook.html`, `f1.5.3-competency.html`, `f1.5.4-cert-report.html` (xuất CSV UTF-8 BOM & PDF in chuẩn Việt),
  - `f1.5.5-kpi.html` (**3 biểu mẫu KPI giảng dạy `frm019a`, `frm019b` (5 ngày tính trên bài thực nộp), `frm019c`**).

---

## 4. Kiểm thử Tự động (Node.js Headless Test Runner)

```powershell
node --test tests/unit/*.test.js tests/integration/*.test.js
```
Hoặc:
```powershell
npm test
```

Muốn chuyển đổi giữa dữ liệu mick và supabase thì sửa dòng 17 config/app.config.js
dataSourceMode: 'mock',
dataSourceMode: 'supabase',