import { useEffect, useRef, useState } from "react";
import { buildXlsx } from "../src/xlsx.js";
import { reasonText, resultLabels, typeLabels, who, type AccessItem } from "./access-labels.js";
import type { History } from "./access-panel.js";
import { api, dayVN, errorText } from "./api.js";
import { Button, Facts, Modal, ModalActions } from "./ui.js";

const columns = ["Thời điểm", "Sự kiện", "Người", "Độ khớp", "Kết quả", "Lý do"];
const pageLimit = 200;
const maxOffset = 100_000; // Trần offset của API lịch sử.

async function fetchAll(
  deviceId: string,
  filters: URLSearchParams,
  endSession: () => void,
  signal: AbortSignal,
  onProgress: (count: number) => void,
) {
  const query = new URLSearchParams(filters);
  // Chốt mốc cuối để sự kiện mới đến giữa chừng không đẩy lệch các trang sau.
  const now = new Date().toISOString();
  const to = query.get("to");
  if (!to || to > now) query.set("to", now);
  query.set("limit", String(pageLimit));
  const items = new Map<string, AccessItem>();
  for (let offset = 0; ; offset += pageLimit) {
    if (offset > maxOffset)
      throw new Error("Có quá nhiều sự kiện để xuất một lần. Hãy chọn khoảng ngày ngắn hơn.");
    query.set("offset", String(offset));
    const page = await api<History>(
      `kits/${deviceId}/access/history?${query}`,
      endSession,
      undefined,
      signal,
    );
    for (const item of page.items) items.set(item.ref_id, item);
    onProgress(items.size);
    if (!page.has_more) return [...items.values()];
  }
}

const toRow = (item: AccessItem) => [
  new Date(item.at),
  typeLabels[item.type],
  who(item),
  item.score,
  resultLabels[item.result][0],
  reasonText(item.reason),
];

function save(bytes: Uint8Array<ArrayBuffer>, name: string) {
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const isoDay = (day: string) => day.split("/").reverse().join("-");
const shownDay = (day: string) => day.split("-").reverse().join("/");

export function ExportHistory({
  deviceId,
  filters,
  summary,
  disabled,
  endSession,
}: {
  deviceId: string;
  filters: URLSearchParams;
  summary: { from: string; to: string; type: string; user: string };
  disabled: boolean;
  endSession: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState<number>();
  const [error, setError] = useState("");
  const running = useRef<AbortController>(null);
  const busy = count !== undefined;
  const today = isoDay(dayVN(new Date()));
  const days = [summary.from, summary.to || today].filter(Boolean);
  const name = `lich-su-ra-vao_${deviceId.replace(/[^\w-]/g, "-")}_${[...new Set(days)].join("_")}.xlsx`;

  useEffect(() => () => running.current?.abort(), []);

  function close() {
    running.current?.abort();
    setCount(undefined);
    setOpen(false);
  }

  async function run() {
    const controller = new AbortController();
    running.current = controller;
    setError("");
    setCount(0);
    try {
      const items = await fetchAll(deviceId, filters, endSession, controller.signal, setCount);
      if (controller.signal.aborted) return;
      if (!items.length) throw new Error("Không có sự kiện nào khớp bộ lọc.");
      save(buildXlsx(columns, items.map(toRow)), name);
      setOpen(false);
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorText(failure));
    } finally {
      if (running.current === controller) setCount(undefined);
    }
  }

  return (
    <>
      <Button
        disabled={disabled}
        onClick={() => {
          setError("");
          setOpen(true);
        }}
      >
        Xuất Excel
      </Button>
      <Modal open={open} title="Xuất lịch sử ra vào" onClose={close}>
        <p>File chứa mọi sự kiện khớp bộ lọc hiện tại, không chỉ trang đang xem.</p>
        <Facts
          items={[
            ["Từ ngày", summary.from ? shownDay(summary.from) : "Từ sự kiện đầu tiên"],
            ["Đến ngày", summary.to ? shownDay(summary.to) : "Đến lúc xuất"],
            ["Loại sự kiện", summary.type],
            ["Người", summary.user],
            ["Các cột", columns.join(", ").toLowerCase()],
            ["Tên file", name],
          ]}
        />
        <p className="text-sm text-muted">File có tên người ra vào. Chỉ gửi cho người cần xem.</p>
        {busy && <p role="status">Đang tải, đã có {count.toLocaleString("vi-VN")} sự kiện…</p>}
        {error && <p role="alert" className="font-semibold text-bad">{error}</p>}
        <ModalActions>
          <Button onClick={close}>Hủy</Button>
          <Button variant="primary" disabled={busy} onClick={() => void run()}>
            Tải file Excel
          </Button>
        </ModalActions>
      </Modal>
    </>
  );
}
