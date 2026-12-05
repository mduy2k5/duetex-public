# DueTeX

Viết LaTeX, biên dịch PDF bằng BusyTeX WebAssembly trong trình duyệt và lưu tài liệu trong repo GitHub private. Web được host công khai bằng GitHub Pages; dữ liệu báo cáo được tải bằng token của từng người.

- Web: https://mduy2k5.github.io/duetex-public/latest.html
- Mã web: https://github.com/mduy2k5/duetex-public
- Báo cáo đã nhập: `mduy2k5/duetex-private`, nhánh `main`, thư mục `reports/latex_20261203/`. Kết nối bằng URL/token sẽ tự nhận diện thư mục báo cáo, không dùng thư mục cũ được ghi cứng.

## Mở và lưu báo cáo

1. Mở web, chọn **Kết nối GitHub** trên thanh trên cùng, cạnh **Đồng bộ ngay**. Nút hiện trạng thái kết nối/đồng bộ; bấm lại để mở phần quản lý GitHub.
2. Nhập **URL repo private**, ví dụ `https://github.com/mduy2k5/duetex-private`, cùng access token. Chọn **Kết nối và mở bản mới nhất** để tự tìm báo cáo trên nhánh `main`. **Tùy chọn nâng cao** cho phép đổi nhánh/thư mục nhưng không bắt buộc. Nếu có một `.duetex.json` hoặc một `main.tex`, ứng dụng nhận diện thư mục đó; repo chưa có báo cáo dùng thư mục gốc. Nếu có nhiều báo cáo độc lập, chọn từ danh sách rồi bấm **Dùng báo cáo này**. Trong lúc chờ chọn, ứng dụng không giữ khóa xử lý; khi tải, hiện số tệp/tiến độ và luôn mở khóa khi xong hoặc lỗi. Hủy/đóng bước chọn sẽ quên token của kết nối đang chờ. Repo vẫn cần có nhánh/commit trước khi kết nối.
3. Trình duyệt mới còn nguyên tài liệu mẫu sẽ mở luôn bản GitHub mới nhất, đóng hộp kết nối và hiện mã commit đã mở. Trình duyệt có checkpoint hợp lệ và không có sửa đổi local cũng mở bản mới ngay. Nếu có nội dung chưa lưu hoặc bản local khác không rõ mốc, ứng dụng giữ nguyên và hiện **Mở bản mới nhất trên GitHub** / **Giữ bản đang soạn**. Lưu bản máy lên GitHub nằm trong mục đối chiếu riêng; kết nối không tự ghi lên GitHub. Có một bản dự phòng local trước khi thay nội dung. Trước khi đổi trình duyệt, bấm **Đồng bộ ngay** ở trình duyệt cũ để gửi sửa đổi lên GitHub.

   Khi chủ động mở bản GitHub, ứng dụng mở tệp TeX chính bằng trạng thái editor mới và đối chiếu nội dung trước khi báo đã mở commit. Cache editor chỉ được dùng lại khi nội dung khớp tệp hiện tại, không chỉ vì trùng tên `main.tex`. Ứng dụng chặn việc lưu nguyên tài liệu mẫu đè lên báo cáo đã có; hãy mở bản GitHub để tiếp tục sửa.
4. Font được tải cùng báo cáo từ GitHub. Nếu là font mới chưa có trong repo, một người dùng **Nhập font riêng** một lần rồi **Đồng bộ ngay** để gửi font; máy khác mở bản mới nhất sẽ nhận font đó. Giữ `main.tex` là tệp chính, chọn XeLaTeX.
5. Sửa nội dung và bấm **Biên dịch**. Cuộn trong khung PDF để xem liên tiếp các trang; số trang cập nhật theo vị trí cuộn, có nhập số để nhảy trang. Zoom và biên dịch lại giữ vị trí đang đọc. Bấm **Lưu PDF** ở góc trên khung PDF để tải bản đang hiển thị về máy; tên tệp theo tệp TeX chính của lần biên dịch (ví dụ `main.pdf`). Nút bật sau khi có PDF. Chỉ vẽ các trang gần vùng xem để giảm bộ nhớ với báo cáo dài. Bản thảo tự lưu bằng IndexedDB trên trình duyệt.
6. Bấm **Đồng bộ ngay** trong khung Đồng bộ báo cáo hoặc trên thanh công cụ. Mỗi lần bấm kiểm tra HEAD: lấy thay đổi remote khi local sạch; gộp/lưu thay đổi local thành commit có thời gian; không tạo commit rỗng nếu không có thay đổi. Không đồng bộ theo chu kỳ, khi quay lại tab hoặc khi có mạng trở lại. Sau lỗi kết nối, bấm nút để thử lại.

**Chọn chữ PDF và xem nguồn:** sau khi biên dịch, kéo chọn chữ trong PDF để copy và đưa phần chọn/con trỏ ở editor đến tệp và dòng TeX tương ứng. Không lấy focus khỏi PDF nên Ctrl+C vẫn sao chép vùng chọn PDF. Dòng trạng thái dưới thanh zoom hiện tệp/dòng đã tìm được. Hỗ trợ tệp chương riêng, zoom và cuộn liên tục; giữ các trang chứa điểm đầu/cuối vùng chọn khi cuộn. Nếu sửa mã sau lần biên dịch, biên dịch lại để cập nhật liên kết. Công thức/macro có thể chỉ về dòng lệnh liên quan; mục lục, tài liệu/ảnh được nhúng hoặc nội dung sinh tự động có thể không có liên kết nguồn.

Liên kết dùng dữ liệu SyncTeX v1 do bộ TeX đã pin sinh ra, chỉ điều hướng đến các tệp thuộc dự án vừa biên dịch. Dữ liệu được giữ trong RAM, không thêm vào GitHub hoặc gửi đi. Vị trí/cột được tinh chỉnh bằng phần chữ chọn nếu tìm thấy gần dòng nguồn. Xem [đặc tả SyncTeX](https://texdoc.org/serve/synctex.man5.pdf/0), [bộ phân tích tham chiếu](https://github.com/jlaurens/synctex) và [PDF.js TextLayer](https://github.com/mozilla/pdf.js/blob/master/src/display/text_layer.js). Các fixture `tests/sync-*` là mẫu thử hai trang được tạo riêng, không chứa báo cáo/font riêng của người dùng.

URL kết nối và token chỉ giữ trong RAM của phiên. Token gửi trực tiếp tới `https://api.github.com` qua Authorization header. Không lưu URL/token vào localStorage, IndexedDB hoặc hosting; không gắn token vào URL, mã nguồn hay log. Tải lại trang cần nhập lại URL/token. Ngắt kết nối sẽ xóa cấu hình trong phiên. Không dùng token của người khác, không chia sẻ token trong chat hoặc đưa token vào repo.

Bản thảo cùng checkpoint gồm **mã commit + hash tệp tương đối** được giữ trong IndexedDB. Checkpoint không chứa URL, owner/repo, token hay configKey. Sau khi nhập lại URL/token, checkpoint phải khớp với commit bất biến trong repo/thư mục vừa kết nối mới được dùng làm base. Nhờ đó tải lại trang không còn làm mất mốc và chặn mọi lần lưu vào thư mục đã có báo cáo. Checkpoint sai hoặc khác thư mục đưa về bước chọn bản, không tự ghi đè. Cấu hình kết nối cũ bị loại bỏ khi ghi lại bản nháp.

Khung **Đồng bộ báo cáo** hiện đích lưu, trạng thái, thời gian kiểm tra/lưu và mã phiên bản. **Lịch sử phiên bản** liệt kê 10 commit gần nhất ảnh hưởng thư mục, có thời gian và liên kết xem diff trên GitHub. Lịch sử là commit Git; không nhân bản cả báo cáo vào thư mục mang thời gian sau mỗi lần lưu. Đồng bộ chỉ chạy theo thao tác của người dùng. Đóng trang quên token, nhưng vẫn giữ bản thảo/checkpoint local.

Tạo **fine-grained PAT** với resource owner phù hợp, chỉ chọn repo báo cáo, quyền **Contents: Read and write**, đặt hạn sử dụng. Không cần quyền Actions/Workflows cho thao tác lưu báo cáo. Xem [hướng dẫn token chính thức](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens).

**Hai người dùng repo cá nhân:** mời người thứ hai làm collaborator để họ có quyền repo. Fine-grained PAT hiện có giới hạn với outside/repository collaborators. Các lựa chọn: repo thuộc organization có cả hai là member để dùng PAT giới hạn repo; hoặc collaborator dùng Git/Git Credential Manager để clone/commit/push. Classic PAT với scope `repo` là lựa chọn khác cho web nhưng có phạm vi rộng hơn; cân nhắc trước khi chọn. Ứng dụng chấp nhận token hợp lệ với quyền cần thiết, không tạo hoặc lưu token thay bạn.

## Cách lưu và xử lý xung đột

- REST Git Database API tạo blob → tree dựa trên cây remote hiện tại → một commit → cập nhật nhánh với `force: false`.
- Giữ checkpoint hash không có URL/token trong IndexedDB, xác minh lại khi kết nối. Thay đổi khác tệp được gộp tự động.
- Cùng một tệp bị sửa ở hai phía, hoặc một phía xóa và phía kia sửa, sẽ dừng lần đồng bộ đó. Chọn **Đối chiếu để chọn bản lưu** để xem bản GitHub và các tệp khác; sau khi đối chiếu/chỉnh sửa, chủ động chọn lưu bản máy thành phiên bản mới hoặc mở bản GitHub. Có **Khôi phục bản trên máy trước đồng bộ** để lấy lại bản dự phòng gần nhất; vẫn nên xuất ZIP cho các bản cần giữ lâu dài.
- Nếu remote đổi ngay trước cập nhật nhánh, GitHub từ chối non-fast-forward. Bấm lưu lại để đọc remote và kiểm tra xung đột; không force push.
- Tệp ngoài thư mục báo cáo và tệp không thuộc phạm vi quản lý được giữ nguyên.
- Đây là đồng bộ theo commit, chưa phải cộng tác từng phím/con trỏ như Overleaf. Với báo cáo một `main.tex` lớn, hai người sửa lệch giờ hoặc chia chương thành các tệp sẽ thuận tiện hơn.

**Font đi cùng báo cáo:** web luôn đồng bộ các tệp `.ttf`, `.otf`, `.ttc` của dự án vào repo private khi bấm **Đồng bộ ngay**, và tải chúng khi mở báo cáo trên trình duyệt khác. Font vừa nhập trên máy nhưng chưa có trên GitHub được giữ khi mở bản remote, để gửi trong lần đồng bộ tiếp theo. Một font đã được theo dõi rồi bị xóa trên GitHub vẫn được xử lý như xóa tệp bình thường. Checkpoint cũ không theo dõi font được xác minh và chuyển tiếp mà không coi font là tệp cần xóa. Trình duyệt không tự đọc font hệ thống: cần nhập font vào dự án một lần. Font riêng không nằm trong repo public hoặc artifact Pages.

Nếu một tab cũ tiếp tục báo lỗi đã sửa, mở `latest.html`: đây là đường vào không thuộc danh sách cache của Service Worker cũ. JavaScript, CSS và worker có tên theo phiên bản nên không bị thay bằng bundle cũ trong cache. Phiên bản hiện ở góc dưới; các bản sau có thông báo **Mở bản mới** và lưu bản thảo local trước khi chuyển. Việc cập nhật chỉ loại cache giao diện cũ, giữ IndexedDB và cache bộ TeX. Không cần xóa dữ liệu trang để nhận bản mới.

## Chạy local và build

Node.js 24+:

```sh
npm ci
npm run prepare:engine
npm test
npm run build
npm run dev
```

`prepare:engine` tải WASM/data từ TeXlyre, kiểm SHA-256 đã pin và chia chunk tối đa 16 MiB. Các chunk không commit vào Git; GitHub Actions lấy chúng khi build. Nếu upstream đổi asset, build dừng để rà soát bản engine thay vì lặng lẽ trộn phiên bản. Tổng static output khoảng 127 MiB, dưới giới hạn site 1 GB hiện tại của Pages. Lần đầu người dùng tải khoảng 120 MiB bộ TeX, sau đó cache.

`.github/workflows/pages.yml` tự kiểm tra, build và deploy sau mỗi push `main`. Trong repo public chọn **Settings → Pages → Source: GitHub Actions**. Không cấp repo public quyền đọc repo báo cáo, không thêm PAT báo cáo vào workflow. Build public không đọc repo private.

Mọi đường dẫn app/worker/PDF/cache đều tính từ vị trí ứng dụng, hỗ trợ project Pages `/duetex-public/`, domain gốc hoặc custom domain. IndexedDB và cache app có namespace theo đường dẫn ứng dụng.

## Phạm vi và riêng tư

XeLaTeX/pdfLaTeX/LuaLaTeX, BibTeX, nhiều tệp, font riêng, nhập/xuất ZIP, PDF.js, lưu local, mở/lưu GitHub private. Chưa có Biber và chưa có sửa đồng thời thời gian thực. Giới hạn đồng bộ 300 tệp, 20 MiB/tệp, 150 MiB tổng. Repo cần có ít nhất một commit/nhánh trước khi web kết nối.

Gói TeX còn thiếu được lấy từ `texlive2026.texlyre.org`; máy chủ đó nhận tên tệp cần tải và metadata kết nối, không nhận nội dung để biên dịch. GitHub nhận các tệp bạn mở/lưu theo thiết kế. Service Worker không intercept/cache GitHub API hoặc Authorization header. Public hosting cung cấp mã ứng dụng; bất kỳ script chạy cùng origin khi token đang mở đều có thể đọc dữ liệu trong phiên, vì vậy cần giữ quyền ghi repo web cho người tin cậy.

Kiểm tra tự động gồm thay/xem liên tiếp ba PDF bằng PDF.js 6 thật (đọc trang, render canvas, hủy loadingTask), giữ PDF cũ khi bản mới lỗi, ngữ cảnh gọi fetch của trình duyệt, tương thích khi thiếu AbortSignal.any/timeout, ngắt phiên, không lộ token trong lỗi, merge khác tệp, xung đột cùng tệp/xóa, race khi cập nhật nhánh, mất xác nhận thành công rồi thử lại, bảo vệ repo public, binary/Unicode, path traversal, scope Service Worker và từ chối chunk sai checksum. Bộ engine đã kiểm chứng riêng với báo cáo 80 trang; xem `BROWSER_DEMO.md` về cách đo và giới hạn browser QA.

## Giấy phép

AGPL-3.0 cho demo và glue BusyTeX/TeXlyre. Source ZIP được cung cấp trên web; repo upstream/build và các giấy phép thư viện nằm trong `vendor/busytex/SOURCE_README.md`, `vendor/busytex/LICENSE`, `app.js.LEGAL.txt`. PDF.js Apache-2.0; CodeMirror/fflate MIT. Các tài liệu và font riêng của người dùng không thuộc repo mã web.
