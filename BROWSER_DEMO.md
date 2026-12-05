# DueTeX Browser Lab

Demo compiler LaTeX chạy trong trình duyệt. Editor CodeMirror, TeXlyre BusyTeX WASM trong Web Worker, PDF.js, lưu bản thảo bằng IndexedDB. Bản tĩnh không có API nhận bản thảo để biên dịch.

## Chạy và build

Node.js 24+. Cài dependency từ package-lock, sau đó:

```sh
npm ci
npm run prepare:engine
npm run build
npm run dev
```

Mở URL loopback được in ra (mặc định http://localhost:4174). Khi lấy mã nguồn bằng `source.zip`, các chunk lớn không nằm trong ZIP; lệnh prepare tải lại từ nguồn và tạo chunk. Các script và manifest mô tả nguồn, checksum và giấy phép.

## Phạm vi

- XeLaTeX mặc định; có pdfLaTeX, LuaLaTeX, BibTeX theo pipeline upstream.
- Nhập nhiều tệp hoặc ZIP với cây thư mục; nhập font vào `fonts/`; tạo tệp, sửa, lưu trên máy, xuất ZIP.
- Xem PDF bằng cuộn liên tục qua các trang; chỉ vẽ các trang gần vị trí đang xem để giảm bộ nhớ. Số trang cập nhật khi cuộn, có nhập số để nhảy trang, zoom và tải PDF/log. Giữ vị trí xem khi zoom hoặc biên dịch lại.
- Kéo chọn/copy chữ PDF qua TextLayer của PDF.js; chọn chữ đồng thời đưa phần chọn ở editor về tệp/dòng nguồn bằng SyncTeX. Giữ focus/vùng chọn PDF cho Ctrl+C. Sau khi sửa mã cần biên dịch lại để cập nhật vị trí; không nhảy nguồn bằng dữ liệu đã cũ.
- Nút hủy dừng Web Worker; giới hạn 5 phút khởi tạo, 10 phút biên dịch.
- Bản GitHub Pages có mở/lưu GitHub private theo commit, gộp sửa đổi khác tệp và dừng khi có xung đột cùng tệp. Chưa có sửa chung từng phím hoặc Biber. Xem README để kết nối repo, quyền token và cách deploy Pages.
- Không đưa tài liệu cá nhân vào bản build, engine hoặc source ZIP. Tài liệu nhập từ UI chỉ nằm trong RAM/IndexedDB của trình duyệt.

## Phân phối bộ TeX

Compiler và basic.data được chia thành chunk tối đa 16 MiB. Service Worker ghép stream theo manifest, kiểm tra SHA-256 khi tải chunk và cache. Từng asset dưới 25 MiB; tải lần đầu tổng WASM + data khoảng 120 MiB chưa tính app. Cần HTTPS hoặc localhost và Service Worker hoạt động. Khi xóa site data, bản thảo và cache đều có thể mất; nên xuất ZIP.

Các gói/font TeX chưa có trong basic được lấy từ https://texlive2026.texlyre.org theo cơ chế upstream và cache bởi Service Worker. Dịch vụ đó nhận tên tệp cần tải và metadata kết nối. Không gọi API biên dịch từ xa, không có analytics. Bản GitHub Pages có ô nhập URL repo và PAT cho phiên; cả hai chỉ trong RAM, token chỉ gửi đến GitHub API. IndexedDB lưu checkpoint chỉ gồm mã commit/hash tệp, không có URL/token; mốc được xác minh lại khi kết nối. Người dùng bấm **Đồng bộ ngay** để lấy/lưu phiên bản; không có đồng bộ định kỳ hoặc tự thử lại. Có lịch sử Git và dừng khi gặp xung đột. Offline chỉ hoạt động khi các asset/gói cần dùng đã được cache; đồng bộ GitHub cần mạng.

## Font Windows

Trình duyệt không tự đọc font hệ thống. Chọn các tệp font của bạn bằng “Nhập font riêng”, sau đó dùng `Path=fonts/` trong fontspec và bấm Đồng bộ ngay để gửi kèm font vào repo private. Máy khác mở báo cáo sẽ tải font cùng tài liệu. Với `cambria.ttc`, phải chọn đúng font face trong collection. Font Times New Roman/Cambria của báo cáo không được đóng gói trong repo mã web public hoặc hosting Pages.

Mẫu đã kiểm chứng với các tệp trên máy thử:

```tex
\usepackage{fontspec,unicode-math}
\setmainfont{times.ttf}[
  Path=fonts/, BoldFont=timesbd.ttf,
  ItalicFont=timesi.ttf, BoldItalicFont=timesbi.ttf]
\setmathfont{cambria.ttc}[Path=fonts/,FontIndex=1]
```

## Kết quả kiểm chứng ngày 04/12/2026

Đã chạy đúng WASM và pipeline vendored dưới một host Node.js để kiểm tra engine, với adapter tải tệp thay cho API trình duyệt. Đây **không phải benchmark trình duyệt** hay phép đo toàn bộ thời gian tải web.

| Bài thử | Kết quả |
| --- | --- |
| Mẫu tiếng Việt, nhiều tệp, XeLaTeX | PDF 1 trang, 24,4 giây |
| Cùng mẫu, pdfLaTeX | PDF 1 trang, 19,8 giây |
| Cùng mẫu, LuaLaTeX | PDF 1 trang, 36,2 giây |
| Times New Roman + Cambria Math, XeLaTeX | PDF 1 trang, 12,8 giây; đã render và xem dấu, đậm/nghiêng, công thức |
| Biên dịch lại mẫu font trên engine đã nạp | 3,7 giây, không tăng số request gói TeX |
| Tài liệu tổng hợp 61 trang, cùng engine đã nạp | 3,8 giây; số trang được xác minh bằng pdfinfo |
| Lệnh TeX sai, sau đó sửa và chạy lại | Lần lỗi trả exit 1, không PDF; lần sửa thành công |
| Checksum | 8 chunk, 2 tệp ghép và 4 script khớp manifest |
| Service Worker dưới adapter Cache API của Node | Ghép cold đúng hash/MIME; worker mới dùng cache khi offline; từ chối chunk bị sửa byte |

Các số đo phụ thuộc máy, nội dung và trạng thái cache; không phải cam kết tốc độ của luận văn thật. Font thử chỉ đọc từ máy, không nằm trong artifact/source ZIP.

Đã mở UI local và bắt đầu khởi tạo compiler qua Service Worker. Kết nối công cụ trình duyệt bị ngắt trước khi xác nhận PDF trên UI. Kiểm tra đầy đủ trên browser về PDF.js, nhập ZIP/font, IndexedDB sau reload, hủy và cache offline **chưa hoàn tất**. Bộ engine đã kiểm tra thêm luận văn 80 trang dưới Node; luồng GitHub đã kiểm tra với API thật trên nhánh thử. Chưa xác nhận thao tác hai người trong browser. Không thay thế bản Docker đang dùng.

Kiểm tra bổ sung chọn chữ/liên kết nguồn: mẫu hai trang nhiều tệp biên dịch bằng cả XeLaTeX, pdfLaTeX và LuaLaTeX; lấy tọa độ chữ từ PDF thật, đối chiếu với SyncTeX rồi chọn đúng tệp/dòng/cột trong CodeMirror state. TextLayer thật được render dưới adapter DOM/canvas Node, kiểm tra zoom, drag selection, giữ vùng chọn khi cuộn, hủy khi đang render và giữ PDF khi lớp chữ lỗi. Với luận văn 80 trang, lấy mẫu 277 đoạn chữ: 228 có vị trí trong tệp dự án, 168 khớp được chữ literal gần dòng nguồn. Các trường hợp còn lại gồm nội dung sinh tự động/macro và vị trí không có dữ liệu nguồn. Đây là kiểm tra khả năng định vị, không phải xác nhận thủ công toàn bộ ánh xạ. Dữ liệu luận văn chỉ nằm trong outputs local.

## Giấy phép và nguồn

Demo phát hành theo AGPL-3.0. Engine vendored từ https://texlyre.org/core/busytex/; mã nguồn/build upstream: https://github.com/TeXlyre/texlyre-busytex-build. Manifest có checksum các script và chunk. Các thay đổi glue của demo là compile-worker, Service Worker, chunking, UI và lưu cục bộ. PDF.js theo Apache-2.0; CodeMirror và fflate theo MIT. Source ZIP có mã demo, script build và nguồn engine glue; nguồn C/TeX build gốc nằm trong repository upstream.
