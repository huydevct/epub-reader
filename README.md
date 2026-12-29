# Tủ sách EPUB / PDF

Kéo thả file EPUB hoặc PDF vào trang web để đọc. Sách và vị trí đang đọc lưu trên server, nên mở lại hoặc đổi thiết bị vẫn đọc tiếp đúng chỗ.

## Chạy bằng Docker

```sh
cp .env.example .env    # rồi sửa mật khẩu trong .env
docker compose up -d --build
```

Mở `http://localhost:3000`. Hướng dẫn chạy ở nhà, đưa lên VPS có HTTPS, cập nhật và sao lưu: [docs/trien-khai.md](docs/trien-khai.md).

## Chạy không cần Docker

Cần Node.js 20.12 trở lên.

```sh
npm install
npm start
```

Terminal sẽ in địa chỉ và mật khẩu. Lần chạy đầu, mật khẩu được tự tạo và lưu trong `data/config.json`. Muốn tự đặt, tạo file `.env`:

```sh
PASSWORD=mật-khẩu-của-bạn
PORT=3000
HOST=0.0.0.0
DATA_DIR=data
```

Đổi mật khẩu sẽ đăng xuất mọi thiết bị.

## Lưu ý

- Toàn bộ sách và vị trí đọc nằm trong `data/`. Sao lưu thư mục này là đủ. Khi chạy Docker, dữ liệu nằm trong volume, xem cách sao lưu ở docs.
- Không mở được sách có khoá bản quyền (DRM) hoặc PDF có mật khẩu.
- PDF: nút A−/A+ để phóng to, thu nhỏ. Chưa có mục lục, chưa chọn/tìm được chữ, liên kết trong trang không bấm được.

## Kiểm thử

```sh
npm test
```
