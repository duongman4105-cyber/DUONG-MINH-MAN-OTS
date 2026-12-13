# G3.10 — Hệ thống truy vết phương tiện qua nhiều camera 

> Hệ thống hỗ trợ phát hiện, tìm kiếm và liên kết các lần xuất hiện của phương tiện trong mạng lưới camera bằng trí tuệ nhân tạo.

## Tổng quan

Trong môi trường có nhiều camera, thông tin về một phương tiện thường được ghi nhận rời rạc theo từng vị trí và thời điểm. Việc tra cứu thủ công mất nhiều thời gian, đặc biệt khi hình ảnh không rõ hoặc biển số không thể nhận diện đầy đủ.

Hệ thống hướng đến việc tổng hợp các dấu hiệu nhận dạng và thông tin thời gian để hỗ trợ tìm kiếm, đối chiếu và liên kết các sự kiện phương tiện trên toàn mạng lưới camera.

## Vai trò của Trí tuệ nhân tạo

AI được tích hợp vào quy trình phân tích hình ảnh và hỗ trợ đối chiếu sự kiện. Tùy theo dữ liệu và mô hình được lựa chọn, hệ thống có thể:

- Phát hiện phương tiện trong hình ảnh hoặc video từ camera.
- Nhận diện và trích xuất biển số để phục vụ tìm kiếm.
- Phân loại phương tiện và ước lượng màu sắc.
- Tạo thông tin đặc trưng để hỗ trợ so khớp các lần xuất hiện giữa nhiều camera.
- Kết hợp kết quả AI với thời gian và vị trí camera để xây dựng chuỗi sự kiện truy vết.

Kết quả AI có thể chưa chính xác trong mọi điều kiện, chẳng hạn khi hình ảnh mờ, thiếu sáng hoặc biển số bị che khuất. Vì vậy, hệ thống cần lưu thông tin sự kiện rõ ràng và hiển thị kết quả theo hướng hỗ trợ người dùng kiểm tra, thay vì coi mọi kết quả nhận diện là khẳng định tuyệt đối.

## Mục tiêu

- Phát hiện phương tiện từ hình ảnh hoặc video camera.
- Trích xuất biển số, loại xe, màu sắc và các đặc trưng liên quan.
- Ghi nhận sự kiện cùng camera, vị trí và thời điểm xuất hiện.
- Tìm kiếm theo biển số, thuộc tính phương tiện và khoảng thời gian.
- Liên kết các sự kiện có khả năng thuộc cùng một phương tiện.
- Hiển thị các lần xuất hiện theo trình tự thời gian để hỗ trợ tra cứu.

## Quy trình xử lý

```text
Camera
  ↓
Phát hiện phương tiện
  ↓
Nhận diện biển số và đặc trưng
  ↓
Lưu sự kiện (phương tiện, camera, thời gian)
  ↓
Đối chiếu và liên kết sự kiện
  ↓
Tìm kiếm, xem kết quả và truy vết
```

## Chức năng chính

### Phân tích dữ liệu bằng AI

- Phát hiện phương tiện trong ảnh hoặc video.
- Nhận diện và trích xuất biển số khi chất lượng hình ảnh cho phép.
- Phân loại phương tiện và ước lượng màu sắc.
- Tạo các đặc trưng phục vụ việc so khớp giữa nhiều camera.

### Quản lý và truy vấn sự kiện

- Tiếp nhận sự kiện từ nhiều camera.
- Lưu thông tin phương tiện, camera và thời điểm ghi nhận.
- Tìm kiếm theo biển số, màu sắc, loại xe và khoảng thời gian.
- Sắp xếp, liên kết và hiển thị chuỗi sự kiện theo thời gian.

## Kiến trúc dự kiến

Hệ thống được tổ chức theo các nhóm thành phần sau:

1. **Nguồn dữ liệu:** hình ảnh hoặc video từ các camera.
2. **Tầng AI:** phát hiện phương tiện, nhận diện biển số và trích xuất đặc trưng.
3. **Tầng xử lý nghiệp vụ:** chuẩn hóa, đối chiếu và liên kết các sự kiện.
4. **Cơ sở dữ liệu:** lưu sự kiện, thông tin camera và kết quả phân tích.
5. **Giao diện tra cứu:** tìm kiếm, xem chi tiết và theo dõi hành trình.

> Công nghệ và cấu trúc thư mục sẽ được cập nhật khi các thành phần của sản phẩm được triển khai.

## Trạng thái dự án

Dự án đang trong giai đoạn xây dựng và hoàn thiện. Các tính năng, hướng dẫn cài đặt và tài liệu kỹ thuật sẽ được bổ sung cùng với tiến độ phát triển.

## Backend API v2.2.0

Backend tạo các bảng phiên bản ROI/topology, embeddings, quyết định duyệt và lịch sử match khi khởi động; các cột mới trên bảng cũ được migrate tự động. Sao lưu MySQL trước lần nâng cấp đầu tiên.

- ROI: `GET/POST /api/v1/cameras/{camera_id}/configs`; topology: `GET/POST /api/v1/sites/{site_id}/topologies`.
- Tạo batch với `total_jobs` chính xác; có thể cung cấp `site_id` và `topology_version_id`. Batch chỉ được ghép khi số job và số job `done` đều bằng `total_jobs`.
- Video gốc được giữ trong `Backend/App/static/uploads`; media Web yêu cầu JWT. Để dùng `<video src>`, lấy URL ký hạn 5 phút từ `GET /api/v1/videos/{video_id}/stream-url`. Nếu cronjob xóa video gốc sau 7 ngày, API media trả `404`. Cài `ffprobe` và `ffmpeg` trên máy chủ để kiểm tra độ phân giải và trích khung hình đầu tiên.
- Duyệt cặp qua `PUT/DELETE /api/v1/batches/{batch_id}/decisions`; chạy lại bằng `POST /api/v1/batches/{batch_id}/match`; xem lịch sử qua `GET /api/v1/batches/{batch_id}/match-runs`.
- API chạy match nhận JSON tùy chọn `{"mode":"single|hybrid","reid_model":"...","plate_enabled":true}`; `single` là mặc định. Chế độ hybrid cần đủ vector FastReID 2048 chiều và SigLIP2 768 chiều theo cấu hình. Thiếu/lệch model trả HTTP 422; điểm hybrid lưu theo thang chuẩn hóa và có thể lớn hơn `1.0`.
- Tùy chọn kích hoạt Kaggle cần Kaggle CLI, `kernel-metadata.json` trong thư mục notebook, và cấu hình `KAGGLE_USERNAME` + `KAGGLE_KEY` (hoặc `KAGGLE_API_TOKEN`), `KAGGLE_KERNEL_SLUG`, `KAGGLE_KERNEL_DIR` trong `Backend/.env`. Không đưa credentials vào source code hoặc database.

## Hướng dẫn phát triển

### Chạy Backend

Trong thư mục `Backend`, cài các gói trong `requirements.txt`, cấu hình `Backend/App/.env` theo `.env.example`, sau đó chạy API:

```powershell
cd Backend\App
..\venv\Scripts\Activate.ps1
uvicorn main:app --reload
```

### Chạy Frontend

Frontend sử dụng React và Vite. Mở terminal thứ hai:

```powershell
cd Frontend
npm install
npm run dev
```

Mặc định giao diện gọi API tại `http://localhost:8000`. Có thể cấu hình URL khác bằng biến `VITE_API_URL` trong `Frontend/.env.local`, ví dụ:

```env
VITE_API_URL=http://127.0.0.1:8000
```

Vite chạy tại cổng `5173`; `CORS_ORIGINS` trong `Backend/App/.env` cần cho phép `http://localhost:5173` và `http://127.0.0.1:5173` (mẫu có sẵn trong `Backend/App/.env.example`). Nếu sửa `.env`, khởi động lại Backend để cấu hình có hiệu lực.

Đăng nhập bằng tài khoản đã cấu hình ở Backend. Người dùng đã đăng nhập có thể tạo/khóa batch, tải video và duyệt cặp; chỉ admin được quản lý user, cấu hình camera/topology và kích hoạt Kaggle. Job xử lý mất heartbeat được thu hồi định kỳ; mặc định timeout là 45 phút (`JOB_TIMEOUT_SEC`) và số lần thử tối đa cấu hình bằng `JOB_MAX_RETRIES`.

### Deploy Frontend lên Vercel

Chọn `Frontend` làm Root Directory; Vercel dùng `npm run build` và thư mục output `dist`. `Frontend/vercel.json` chuyển `/api/*` và `/health` sang VPS, đồng thời fallback các route giao diện về `index.html`. Khi dùng rewrite này, không đặt `VITE_API_URL` trên Vercel để trình duyệt gọi API cùng origin. VPS hiện dùng HTTP nên chỉ nên dùng để thử nghiệm; triển khai thật cần HTTPS. Upload video lớn không phù hợp proxy qua Vercel do giới hạn request body, nên cần API HTTPS riêng cho luồng tải video.

## Phạm vi và giới hạn

Kết quả nhận diện và liên kết chỉ có tính chất hỗ trợ tra cứu. Độ chính xác phụ thuộc vào chất lượng hình ảnh, điều kiện ánh sáng, góc quay, độ rõ của biển số, dữ liệu đầu vào và cấu hình mô hình.

Việc triển khai thực tế cần:

- Có quy trình kiểm tra và xác minh kết quả bởi người có thẩm quyền.
- Bảo vệ dữ liệu hình ảnh, biển số và thông tin liên quan.
- Tuân thủ các quy định hiện hành về quyền riêng tư và quản lý dữ liệu.
- Kiểm soát quyền truy cập, thời hạn lưu trữ và việc sử dụng dữ liệu.

## Thông tin dự án

| Hạng mục | Nội dung |
| --- | --- |
| Mã đề tài | G3.10 |
| Tên đề tài | Xây dựng hệ thống truy vết phương tiện qua nhiều camera |
| Sản phẩm | Mô hình truy vết, cơ sở dữ liệu sự kiện và giao diện tìm kiếm |

## Thành viên nhóm

| STT | Họ và tên | MSSV |
| --- | --- | --- |
| 1 | Dương Minh Mẫn | 079205005433 |
| 2 | Triệu Thị Bảo Trâm | 082305000715 |
| 3 | Nguyễn Tấn Phát | 079205027571 |
| 4 | Nguyễn Phúc An | 079205014935 |
| 5 | Nguyễn Hoàng Khiêm | 080205014003 |