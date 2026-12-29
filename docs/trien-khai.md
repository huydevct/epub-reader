# Triển khai bằng Docker

Chọn một trong hai cách:

| | Dùng khi | Địa chỉ |
|---|---|---|
| [Ở nhà](#cách-1-chạy-ở-nhà) | Các thiết bị dùng chung Wi-Fi | `http://192.168.x.x:3000` |
| [VPS](#cách-2-chạy-trên-vps-có-https) | Muốn đọc ở mọi nơi | `https://sach.example.com` |

Cần Docker và Docker Compose 2.24 trở lên. Kiểm tra bằng `docker compose version`.

## Cách 1: Chạy ở nhà

1. Trong thư mục dự án, tạo file cấu hình rồi sửa `PASSWORD`:

   ```sh
   cp .env.example .env
   ```

2. Build và chạy:

   ```sh
   docker compose up -d --build
   ```

3. Tìm IP của máy chạy server (Linux: `hostname -I`), rồi mở `http://<IP>:3000` trên điện thoại hoặc máy tính bảng cùng Wi-Fi.

App tự chạy lại khi máy khởi động lại, miễn là Docker được bật cùng hệ thống.

Nếu cổng 3000 đã bị dùng, đổi `PORT` trong `.env` rồi chạy lại lệnh ở bước 2.

> Cách này dùng HTTP, chỉ hợp với mạng trong nhà. Đừng mở cổng này ra internet: mật khẩu sẽ truyền đi không mã hoá.

## Cách 2: Chạy trên VPS có HTTPS

Caddy đứng trước app, tự xin và gia hạn chứng chỉ HTTPS. App không mở cổng nào ra ngoài.

**Chuẩn bị:** một tên miền có bản ghi A trỏ về IP của VPS, và cổng 80, 443 mở, chưa có chương trình nào dùng.

1. Chép mã nguồn lên VPS (chạy trên máy của bạn):

   ```sh
   rsync -av --exclude .git --exclude node_modules --exclude data --exclude .env --exclude '*.epub' ./ user@ip-vps:~/epub-reader/
   ```

2. Trên VPS, tạo file cấu hình:

   ```sh
   cd ~/epub-reader
   cp .env.example .env
   ```

   Sửa `.env`, dùng mật khẩu dài và khó đoán vì trang này ai cũng truy cập được:

   ```sh
   PASSWORD='một-mật-khẩu-dài'
   DOMAIN=sach.example.com
   COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml
   ```

   Dòng `COMPOSE_FILE` giúp mọi lệnh `docker compose` bên dưới tự dùng thêm phần HTTPS.

3. Build và chạy, rồi mở `https://sach.example.com`:

   ```sh
   docker compose up -d --build
   ```

**VPS đã có sẵn nginx hoặc proxy khác?** Bỏ hai dòng `DOMAIN` và `COMPOSE_FILE`, đặt `PORT=127.0.0.1:3000` để app chỉ nghe trong máy, rồi trỏ proxy vào `http://127.0.0.1:3000`. Với nginx, cần thêm:

```nginx
client_max_body_size 200m;
proxy_set_header X-Forwarded-Proto $scheme;
```

## Cấu hình trong `.env`

| Biến | Ý nghĩa |
|---|---|
| `PASSWORD` | Mật khẩu đăng nhập. Để trống thì app tự tạo và in ra log. Đổi mật khẩu sẽ đăng xuất mọi thiết bị. |
| `PORT` | Cổng trên máy chủ, mặc định 3000. Không dùng khi chạy kèm Caddy. |
| `DOMAIN` | Tên miền cho HTTPS. |
| `COMPOSE_FILE` | Các file Compose được dùng. |

Sửa `.env` xong, chạy `docker compose up -d` để áp dụng.

## Vận hành

```sh
docker compose ps                  # trạng thái, "healthy" là đang chạy tốt
docker compose logs -f app         # xem log
docker compose stop                # tạm dừng
docker compose up -d --build       # chạy lại, hoặc cập nhật sau khi có mã mới
```

Cập nhật hay tạo lại container không làm mất sách.

> **Đừng chạy `docker compose down -v`** nếu chưa sao lưu: `-v` xoá toàn bộ sách và vị trí đọc. `docker compose down` không có `-v` thì an toàn.

## Sao lưu và khôi phục

Sách và vị trí đọc nằm trong volume `epub-reader_data`. Sao lưu ra một file:

```sh
docker compose exec -T app tar -C /app/data -czf - . > sao-luu.tgz
```

File này chứa cả khoá đăng nhập, nên cất ở nơi riêng tư.

Khôi phục, kể cả trên máy mới, khi app đang chạy:

```sh
docker compose exec -T app tar -C /app/data -xzf - < sao-luu.tgz
docker compose restart app
```

Nếu trước đó bạn đã chạy bằng `npm start` và có sách trong `data/`, chuyển vào Docker như sau:

```sh
tar -C data -czf - . | docker compose exec -T app tar -C /app/data -xzf -
docker compose restart app
```

## Khi gặp lỗi

| Hiện tượng | Cách xử lý |
|---|---|
| Quên mật khẩu | Xem `PASSWORD` trong `.env`. Nếu để trống: `docker compose exec app cat data/config.json` |
| `port is already allocated` | Đổi `PORT` trong `.env`. Với Caddy, tắt chương trình đang giữ cổng 80 hoặc 443. |
| Điện thoại không vào được, máy chủ thì vào được | Kiểm tra cùng Wi-Fi, và tường lửa có cho phép cổng 3000 không. |
| HTTPS báo lỗi chứng chỉ | Xem `docker compose logs caddy`. Thường do tên miền chưa trỏ đúng IP hoặc cổng 80, 443 bị chặn. |
| "Sai quá nhiều lần" | Chờ 15 phút, hoặc `docker compose restart app`. Khi có proxy đứng trước, giới hạn này tính chung cho mọi người. |
