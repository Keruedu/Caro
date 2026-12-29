# Caro

Cờ caro online: chơi với người khác, đánh với máy, hoặc vào xem ván đang diễn ra.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Keruedu/Caro)

## Tính năng

- **Nhiều người chơi:** ghép nhanh, tạo phòng công khai hoặc riêng tư, mời bằng link hay mã 5 ký tự.
- **Khán giả:** xem trực tiếp mọi ván, chat, và vào thay khi có ghế trống. Link xem có dạng `/#MÃ-xem`.
- **Đánh với máy:** ba mức dễ, vừa, khó.
- **Phòng xoay vòng:** tối đa 20 người một phòng, nhiều bàn đánh cùng lúc, tự ghép ván kế tiếp và có bảng xếp hạng (thắng 3 điểm, hòa 1). *Thắng ở lại*: thua xuống cuối hàng chờ. *Vòng tròn*: lần lượt ai cũng gặp ai.
- **Giải đấu:** chọn 3 tới 20 người. Vòng tròn 1 hoặc 2 lượt, hay loại trực tiếp có nhánh đấu, tranh hạng ba và chung kết. Xong thì trao hạng nhất, nhì, ba.
- **Cổ vũ:** thả cảm xúc trong ván, khán giả đoán ai thắng (khóa sau 10 nước).
- **Bàn lớn:** kéo, phóng to bằng hai ngón hoặc nút, có bản đồ thu nhỏ từ 30 × 30.
- Cỡ bàn tùy chọn từ 10 × 10 tới 100 × 100, phóng to và kéo được. Luật chặn hai đầu hoặc tự do, 30 hoặc 60 giây mỗi nước.
- Oẳn tù tì trước ván đầu để chọn người đi trước, có 10 giây để ra; hòa ba lần thì bốc thăm. Các ván sau đổi bên. Giải đấu thì ai được đi trước ít hơn sẽ đi trước, ngang nhau mới oẳn tù tì.
- Tạm dừng: đồng hồ đứng, bàn được che lại. Đánh với người thì mỗi người dừng được 2 lần một ván, mỗi lần tối đa 5 phút.
- Xin đi lại, đầu hàng, ván mới (đổi bên), tính điểm, vào lại phòng khi rớt mạng trong 60 giây.

## Chạy trên máy

Cần Node.js 20 trở lên.

```sh
npm install
npm start      # http://localhost:3000
npm test
```

## Cấu trúc

| Đường dẫn | Vai trò |
| --- | --- |
| `server/index.js` | HTTP, file tĩnh, WebSocket |
| `server/hub.js` | Phòng chơi, lượt đi, đồng hồ, khán giả, chat |
| `public/shared/rules.js` | Luật thắng, dùng chung cho server và trình duyệt |
| `public/shared/ai.js` | Máy đánh, chạy trong Web Worker của người chơi |
| `public/app.js` | Giao diện |

Server kiểm tra mọi nước đi. Riêng nước của máy do trình duyệt người chơi tính để không tốn CPU server.

## Deploy lên Render

Bấm nút ở đầu trang, hoặc vào Render chọn **New > Blueprint** rồi trỏ tới repo này. Cấu hình nằm trong `render.yaml`.

Phòng chơi và bảng xếp hạng nằm trong bộ nhớ, nên mỗi lần server khởi động lại thì sẽ mất. Gói free tự ngủ sau 15 phút không có ai dùng, và lần vào tiếp theo mất khoảng một phút để chạy lại.
