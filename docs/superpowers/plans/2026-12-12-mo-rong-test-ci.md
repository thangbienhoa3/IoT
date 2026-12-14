# Kế hoạch triển khai: Mở rộng test trong CI

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Mục tiêu:** Đưa vào CI các test còn thiếu cho script nạp flash, script migration bảng phân vùng, hàm `api()` của Web Console và build hai profile firmware chưa được kiểm.

**Kiến trúc:** Test script Bash viết bằng Python `unittest` gọi script qua `subprocess` (giống `scripts/test_pinout.py`) và chạy trong job `lint`. Test web dùng `node:test` qua `tsx --test`, chạy cùng bộ test Kit Console hiện có. Build thêm profile được đưa vào job firmware hiện có, dùng chung cache. Không thêm dependency mới.

**Công nghệ:** Python 3 `unittest`, Bash, Node 22 `node:test`, GitHub Actions, ESP-IDF v5.4.3.

**Nguồn:** báo cáo `.local/tai-lieu/bao-cao-ci/index.html` (mục 7) và phân tích khoảng trống test ngày 12/12/2026.

## Ràng buộc chung

- Không test nào được mở cổng serial, gọi `esptool`/`idf.py flash` hay chạm vào bo thật. Mọi test script phải dừng trước dòng `source "$ROOT/scripts/idf-env.sh"`.
- Không đổi `APP_OFFSET="0x20000"`, `PROTECTED_SIZE="0x20000"`, `APP_MAX_BYTES=$((0x3f0000))` và các bước esptool trong hai script bảo vệ.
- Mảng Bash có dấu phẩy phải bọc ngoặc kép (tránh `SC2054`).
- Không thêm dependency npm hay pip.
- Thông báo, tên test và tài liệu viết bằng tiếng Việt.
- Commit theo Conventional Commits, **chỉ commit khi người dùng yêu cầu**. Làm trên nhánh mới `features/ci-test-bao-ve` tách từ `main`. Không đụng vào các thay đổi chưa commit của người dùng trong `tools/kit-console/src/server.ts` và `test/auth.test.ts`.

## Ngoài phạm vi

- Tách logic quyết định từ `firmware/kit-console/main/` sang `core/`. Phần này đi cùng kế hoạch `2026-12-11-face-auto-unlock.md`, vốn đã có host test riêng.
- Đo độ phủ (`c8`, `llvm-cov`) và test trên bo thật bằng self-hosted runner.

## Những điểm reviewer cần soi

1. **Máy dev có cổng serial trùng tên cổng giả:** test phải tự bỏ qua (`skipTest`) nếu cổng giả tồn tại, để không bao giờ chạy tới esptool. (Task 1, `setUp`)
2. **`--port` là tham số cuối, không có giá trị:** script phải thoát mã khác 0 và không in `Bat dau nap`. (Task 1, `test_port_thieu_gia_tri`)
3. **Ảnh đúng bằng giới hạn `0x3f0000` byte:** vẫn qua bước kiểm kích thước. Chỉ cần thêm 1 byte là bị từ chối. (Task 1)
4. **Sau khi chuyển chỗ, cổng không tồn tại vẫn bị chặn trước khi nạp môi trường ESP-IDF.** (Task 1, `test_cong_khong_ton_tai_dung_truoc_idf`)
5. **Migration bị từ chối không được tạo thư mục sao lưu trong `.local/`.** (Task 2)

---

### Task 1: Test các trường hợp từ chối của `flash-kit-app-only.sh` và bất biến ghi flash

**Files:**
- Tạo: `scripts/test_flash_guard.py`
- Sửa: `scripts/flash-kit-app-only.sh` (chuyển khối kiểm tra `-e "$PORT"`)
- Sửa: `.github/workflows/ci.yml` (bước "Kiểm tra repository, pinout và registry firmware" của job `lint`)
- Sửa: `docs/how-to/build-va-ci.md` (đoạn mô tả job `lint`)

**Giao diện:**
- Tạo ra: hàm `run_script(name: str, *args: str, env: dict | None = None) -> subprocess.CompletedProcess`, chạy `bash scripts/<name> ...` với `IOT_OUTPUT_ROOT` trỏ vào thư mục tạm và `capture_output=True, text=True, timeout=30` (chặn vòng lặp vô hạn khi phân tích tham số lỗi). Task 2 dùng lại hàm này.
- Tạo ra: hằng `FAKE_PORT = "/dev/ttyUSB99"`.

- [ ] **Bước 1: Viết test**

Trong `scripts/test_flash_guard.py` tạo class `FlashAppOnlyRefusal(unittest.TestCase)`. `setUp` tạo thư mục tạm và gọi `skipTest` nếu `os.path.exists(FAKE_PORT)`. Mỗi test kiểm `returncode`, một đoạn trong `stderr`, và `"Bat dau nap" not in stdout`:

| Test | Tham số | Mã thoát | Đoạn trong `stderr` |
|---|---|---|---|
| `test_khong_tham_so` | (không có) | 2 | `thieu --port` |
| `test_thieu_xac_nhan` | `--port FAKE_PORT --image <1 KiB>` | 2 | `thieu --port` |
| `test_tham_so_la_offset` | `... --confirm-app-only --offset 0x0` | 2 | `khong duoc ho tro: --offset` |
| `test_cong_sai_dinh_dang` | `--port /dev/disk0` | 2 | `cong serial khong hop le` |
| `test_baud_sai` | `--baud abc` | 2 | `baud rate khong hop le` |
| `test_thieu_file_anh` | `--image <không tồn tại>` | 2 | `khong tim thay file anh app` |
| `test_anh_rong` | ảnh 0 byte | 1 | `rong hoac vuot` |
| `test_anh_vuot_gioi_han` | ảnh `0x3f0001` byte (tạo bằng `os.truncate`) | 1 | `rong hoac vuot` |
| `test_anh_dung_gioi_han` | ảnh `0x3f0000` byte | 2 | `khong tim thay cong serial` |
| `test_cong_khong_ton_tai_dung_truoc_idf` | ảnh 1 KiB, cổng `FAKE_PORT` | 2 | `khong tim thay cong serial` |
| `test_port_thieu_gia_tri` | `--image <1 KiB> --confirm-app-only --port` | khác 0 | (không kiểm) |
| `test_mqtt_khong_co_sdkconfig` | `--require-mqtt`, không có `project_description.json` | 1 | `CONFIG_KIT_TRANSPORT_MQTT=y` |
| `test_mqtt_bi_tat` | `config_file` trỏ tới file chứa `# CONFIG_KIT_TRANSPORT_MQTT is not set` | 1 | `CONFIG_KIT_TRANSPORT_MQTT=y` |
| `test_mqtt_bat_qua_buoc_kiem` | `config_file` trỏ tới file chứa `CONFIG_KIT_TRANSPORT_MQTT=y` | 2 | `khong tim thay cong serial` |

Trừ dòng đang kiểm, các tham số khác dùng giá trị hợp lệ: `--port FAKE_PORT --image <ảnh 1 KiB> --confirm-app-only`. Với ba test `--require-mqtt`, đặt ảnh ở `<tmp>/build/app.bin` và `project_description.json` ở `<tmp>/build/`.

Cũng trong file này, tạo class `FlashWriteInvariant(unittest.TestCase)`. Các file cần quét là `iot`, `scripts/*.sh`, `tests/host/run.sh` và `scripts/*.py` (bỏ `test_*.py`).
- `test_khong_co_lenh_xoa_hay_efuse`: không dòng nào khớp `re.compile(r"erase_flash|erase_region|erase-flash|espefuse|burn_efuse|\bidf\.py\b.*\s(flash|app-flash)\b")`.
- `test_chi_hai_lenh_write_flash`: các dòng chứa `write_flash` đúng là 2 dòng. Dòng trong `flash-kit-app-only.sh` chứa `"$APP_OFFSET"`, dòng trong `migrate-partition-table-face-store.sh` chứa ` 0x8000 `.

- [ ] **Bước 2: Chạy để thấy test fail**

Lệnh: `python3 -m unittest discover -s scripts -p test_flash_guard.py -v`
Kết quả mong đợi: `test_baud_sai`, `test_thieu_file_anh`, `test_anh_rong`, `test_anh_vuot_gioi_han`, `test_mqtt_khong_co_sdkconfig` và `test_mqtt_bi_tat` FAIL. Lý do là script hiện kiểm cổng tồn tại trước, nên thoát mã 2 với `khong tim thay cong serial`. Hai test bất biến PASS.

- [ ] **Bước 3: Chuyển chỗ khối kiểm tra cổng trong `scripts/flash-kit-app-only.sh`**

Chuyển nguyên khối `if [[ ! -e "$PORT" ]]; then ... exit 2; fi` xuống ngay trước `source "$ROOT/scripts/idf-env.sh"`. Không sửa gì khác. Kiểm tra định dạng cổng (regex) vẫn giữ nguyên chỗ cũ.

- [ ] **Bước 4: Chạy để thấy test pass**

Lệnh: `python3 -m unittest discover -s scripts -p test_flash_guard.py -v && shellcheck --severity=warning scripts/flash-kit-app-only.sh && python3 scripts/check_repository.py`
Kết quả mong đợi: 16 test OK, shellcheck không in gì, `PASS: registry firmware...`.

- [ ] **Bước 5: Đưa vào CI và tài liệu**

Trong `.github/workflows/ci.yml`, thêm dòng `python3 -m unittest discover -s scripts -p test_flash_guard.py` vào cuối bước "Kiểm tra repository, pinout và registry firmware". Trong `docs/how-to/build-va-ci.md`, bổ sung vào mô tả job `lint`: "test các trường hợp từ chối của script nạp flash và bất biến chỉ ghi `0x20000`/`0x8000`".

- [ ] **Bước 6: Commit (khi người dùng yêu cầu)**

```bash
git add scripts/test_flash_guard.py scripts/flash-kit-app-only.sh .github/workflows/ci.yml docs/how-to/build-va-ci.md
git commit -m "test(flash): kiểm tra từ chối của script nạp ota_0 và bất biến ghi flash"
```

### Task 2: Test các trường hợp từ chối của `migrate-partition-table-face-store.sh`

**Files:**
- Sửa: `scripts/test_flash_guard.py` (thêm class)

**Giao diện:**
- Dùng: `run_script`, `FAKE_PORT` từ Task 1.

- [ ] **Bước 1: Viết test**

Thêm class `MigrationRefusal(unittest.TestCase)`, `setUp` giống Task 1. Tham số hợp lệ gốc: `--port FAKE_PORT --backup <file tạm 1 KiB> --backup-sha256 <64 ký tự "a"> --confirm-face-store-migration`. Mỗi test kiểm mã thoát, đoạn trong `stderr`, và số thư mục `face-store-migration.*` trong `<repo>/.local` trước và sau khi chạy không đổi.

| Test | Thay đổi so với tham số gốc | Mã thoát | Đoạn trong `stderr` |
|---|---|---|---|
| `test_tro_giup` | chỉ `--help` | 0 | (không kiểm) |
| `test_khong_tham_so` | (không có) | 1 | `Cần bản sao, SHA-256 và xác nhận migration.` |
| `test_tham_so_la` | thêm `--offset 0x0` | 1 | `Tham số không được hỗ trợ: --offset` |
| `test_port_bi_nuot_tham_so` | `--port --backup x` | 1 | `Thiếu giá trị cho --port` |
| `test_sha_viet_hoa` | SHA-256 64 ký tự `"A"` | 1 | `Cần bản sao, SHA-256` |
| `test_sha_63_ky_tu` | SHA-256 63 ký tự | 1 | `Cần bản sao, SHA-256` |
| `test_thieu_xac_nhan` | bỏ `--confirm-face-store-migration` | 1 | `Cần bản sao, SHA-256` |
| `test_cong_khong_ton_tai` | giữ nguyên | 1 | `không hợp lệ hoặc không tồn tại` |

- [ ] **Bước 2: Chạy test**

Lệnh: `python3 -m unittest discover -s scripts -p test_flash_guard.py -v`
Kết quả mong đợi: 24 test OK. Đây là test mô tả hành vi đang có. Để chắc test có tác dụng, tạm đổi regex SHA trong script thành `^[0-9a-fA-F]{64}$`: `test_sha_viet_hoa` phải FAIL. Sau đó hoàn tác thay đổi tạm.

- [ ] **Bước 3: Commit (khi người dùng yêu cầu)**

```bash
git add scripts/test_flash_guard.py
git commit -m "test(flash): kiểm tra từ chối của script migration bảng phân vùng"
```

### Task 3: Test hàm `api()` và helper của Web Console

**Files:**
- Tạo: `tools/kit-console/test/web-api.test.ts`

**Giao diện:**
- Dùng: `api`, `ApiError`, `showTime`, `errorText` từ `../web/api.ts` (đã có sẵn, không sửa).

- [ ] **Bước 1: Viết test**

Thay `fetch` bằng `t.mock.method(globalThis, "fetch", async (url, init) => new Response(...))` và ghi lại `url`/`init` để kiểm:

- `WA01 GET gửi same-origin, không body và trả JSON`: `url === "/api/devices"`, `init.method === "GET"`, `init.credentials === "same-origin"`, `init.body === undefined`, kết quả `deepEqual` với JSON trả về.
- `WA02 POST JSON kèm CSRF`: với `{ body: { a: 1 }, csrf: "t" }` thì headers có `"Content-Type": "application/json"` và `"X-CSRF-Token": "t"`, `init.body === '{"a":1}'`.
- `WA03 tải firmware nhị phân`: với `binary: { version: "1.2.3", sha256: "ab", file }` thì headers có `application/octet-stream`, `X-Firmware-Version: 1.2.3`, `X-Firmware-Sha256: ab`, và `init.body === file`.
- `WA04 401 gọi onUnauthorized đúng một lần`: server trả `401 {"message":"Hết phiên","error":"auth"}`. `assert.rejects` với `ApiError` có `status === 401`, `message === "Hết phiên"`, `code === "auth"`. Callback được gọi đúng 1 lần.
- `WA05 lỗi không có JSON dùng thông báo mặc định`: server trả `500` body `"x"`, nhận `ApiError` có message `"Máy chủ không thể xử lý yêu cầu."` và `code === undefined`.
- `WA06 204 trả undefined`.
- `WA07 mất kết nối`: `fetch` ném lỗi, nhận `Error` có message `"Không kết nối được với máy chủ."`.
- `WA08 200 nhưng body không phải JSON`: nhận message `"Máy chủ trả về dữ liệu không hợp lệ."`.
- `WA09 showTime coi chuỗi MariaDB là UTC và errorText`: `showTime("2026-12-12 13:00:00") === new Date("2026-12-12T13:00:00Z").toLocaleString("vi-VN")`; `errorText(new Error("x")) === "x"`; `errorText("x") === "Yêu cầu không thành công."`.

- [ ] **Bước 2: Chạy test**

Lệnh: `cd tools/kit-console && npx tsx --test test/web-api.test.ts`
Kết quả mong đợi: 9 test pass. Để chắc test có tác dụng, tạm đổi `response.status === 401` trong `web/api.ts` thành `402`: WA04 phải FAIL. Sau đó hoàn tác.

- [ ] **Bước 3: Kiểm tra build và toàn bộ test**

Lệnh: `npm run build --prefix tools/kit-console && bash scripts/test-kit-mariadb.sh`
Kết quả mong đợi: build OK, `# tests 105`, `# fail 0`. CI tự chạy file mới vì đã gom `test/*.test.ts`.

- [ ] **Bước 4: Commit (khi người dùng yêu cầu)**

```bash
git add tools/kit-console/test/web-api.test.ts
git commit -m "test(web-console): kiểm tra api() và helper hiển thị lỗi, thời gian"
```

### Task 4: Build thêm profile mặc định và `mqtt` trong CI

**Files:**
- Sửa: `.github/workflows/ci.yml` (job `firmware-face`, job `ci-ok`)
- Sửa: `docs/how-to/build-va-ci.md` (đoạn mô tả job firmware và giới hạn thời gian)

- [ ] **Bước 1: Build thử trên máy local**

Lệnh: `python3 scripts/firmware.py build kit_console && python3 scripts/firmware.py build kit_console --profile mqtt`
Kết quả mong đợi: cả hai lệnh thoát mã 0. Nếu lỗi thì dừng và báo lại, không sửa firmware trong task này.

- [ ] **Bước 2: Sửa workflow**

- Đổi tên job `firmware-face` thành `firmware` và sửa `needs: [lint, test, firmware]` trong `ci-ok`.
- Đổi `CCACHE_MAXSIZE` từ `300M` thành `600M` vì 3 profile dùng chung cache.
- Thêm bước `Build profile mặc định và MQTT` ngay sau bước "Build và kiểm tra ngân sách bộ nhớ Face", chạy hai lệnh ở Bước 1.
- Giữ nguyên bước tóm tắt bộ nhớ và artifact `verification-face`.

- [ ] **Bước 3: Kiểm tra workflow**

Lệnh: `python3 -c "import yaml,sys; yaml.safe_load(open('.github/workflows/ci.yml'))"` (hoặc `actionlint` nếu có).
Kết quả mong đợi: không lỗi. Trên PR: job `firmware` đạt. Lần push `main` thứ hai, khi đã có cache, chạy dưới 6 phút.

- [ ] **Bước 4: Cập nhật tài liệu**

Trong `docs/how-to/build-va-ci.md`, thay mọi chỗ nhắc `firmware-face` bằng `firmware`, ghi rằng job build ba profile (mặc định, `mqtt`, `face`) và chỉ profile `face` có cổng ngân sách bộ nhớ.

- [ ] **Bước 5: Commit (khi người dùng yêu cầu)**

```bash
git add .github/workflows/ci.yml docs/how-to/build-va-ci.md
git commit -m "ci: build thêm profile mặc định và MQTT của Kit Console"
```

## Thứ tự và ước lượng

| Task | Phụ thuộc | Ước lượng | Thêm vào thời gian CI |
|---|---|---|---|
| 1. Script nạp flash | — | 1–2 giờ | < 5 giây |
| 2. Script migration | Task 1 | 30–60 phút | < 5 giây |
| 3. Web `api()` | — | 1 giờ | < 2 giây |
| 4. Build 2 profile | — | 1 giờ + 1 lần chạy CI | 2–4 phút (khi trúng cache) |

Task 3 và 4 độc lập với 1 và 2, có thể làm song song. Nên gộp cả 4 task vào một PR, hoặc tách thành 2 PR (script và web/firmware) nếu muốn review nhanh.
