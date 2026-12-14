export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

// Giờ ngắn "hh:mm:ss dd/mm" cho bảng hẹp; nhận ISO hoặc chuỗi DATETIME UTC của MariaDB.
export const atTime = (value: string) => {
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  const two = (n: number) => String(n).padStart(2, "0");
  // ICU vi-VN in ngày-tháng ngắn là "13-12"; tự ghép để khớp "13/12/2026" ở nơi khác.
  return `${d.toLocaleTimeString("vi-VN", { hour12: false })} ${two(d.getDate())}/${two(d.getMonth() + 1)}`;
};

export const showTime = (value: string | number) =>
  new Date(
    typeof value === "string" && !value.includes("T")
      ? value.replace(" ", "T") + "Z"
      : value,
  ).toLocaleString("vi-VN");

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Yêu cầu không thành công.";

export async function api<T>(
  path: string,
  onUnauthorized: () => void,
  options?: {
    body: unknown;
    csrf?: string;
    method?: "PUT";
    binary?: { version: string; sha256: string; file: File };
  },
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
      credentials: "same-origin",
      signal,
      method: options ? (options.method ?? "POST") : "GET",
      headers: options
        ? {
            ...(options.binary
              ? {
                  "Content-Type": "application/octet-stream",
                  "X-Firmware-Version": options.binary.version,
                  "X-Firmware-Sha256": options.binary.sha256,
                }
              : { "Content-Type": "application/json" }),
            ...(options.csrf ? { "X-CSRF-Token": options.csrf } : {}),
          }
        : undefined,
      body:
        options?.binary?.file ??
        (options ? JSON.stringify(options.body) : undefined),
    });
  } catch {
    throw new Error("Không kết nối được với máy chủ.");
  }
  if (response.status === 401) onUnauthorized();
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    // Fastify trả cả URL và tham số lọc khi phiên bản máy chủ thiếu route.
    const message = typeof result?.message === "string" ? result.message : "";
    const missingRoute = response.status === 404 && message.startsWith("Route ");
    throw new ApiError(
      missingRoute
        ? "Chức năng này chưa có trên máy chủ. Hãy liên hệ quản trị viên để kiểm tra phiên bản."
        : message || "Máy chủ không thể xử lý yêu cầu.",
      response.status,
      result?.error,
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json().catch(() => {
    throw new Error("Máy chủ trả về dữ liệu không hợp lệ.");
  });
}

export function pollVisible(
  load: (signal: AbortSignal) => Promise<number | void>,
  interval = 1500,
) {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  async function poll() {
    if (running || abort.signal.aborted) return;
    running = true;
    let delay = interval;
    try {
      if (!document.hidden) delay = (await load(abort.signal)) ?? interval;
    } finally {
      running = false;
      if (!abort.signal.aborted) timer = setTimeout(poll, delay);
    }
  }

  function resume() {
    if (document.hidden) return;
    clearTimeout(timer);
    void poll();
  }
  document.addEventListener("visibilitychange", resume);
  void poll();
  return () => {
    document.removeEventListener("visibilitychange", resume);
    clearTimeout(timer);
    abort.abort();
  };
}

export function sampleTime(value: string | null, withSeconds = false) {
  if (!value) return "—";
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  const two = (n: number) => String(n).padStart(2, "0");
  const seconds = withSeconds ? `:${two(d.getSeconds())}` : "";
  return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}${seconds}`;
}
