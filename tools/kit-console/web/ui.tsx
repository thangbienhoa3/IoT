import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import {
  useId,
  type ComponentProps,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";

export const cx = (...names: (string | false | null | undefined)[]) =>
  names.filter(Boolean).join(" ");

const buttonStyles = {
  primary: "border-ok bg-ok text-white hover:border-ok-deep hover:bg-ok-deep",
  secondary: "border-edge bg-white text-ink hover:bg-hover",
  danger: "border-bad-line bg-white text-bad hover:bg-bad-soft",
  "danger-solid": "border-bad bg-bad text-white hover:bg-[#991b1b]",
};

export function Button({
  variant = "secondary",
  className,
  ...props
}: ComponentProps<"button"> & { variant?: keyof typeof buttonStyles }) {
  return (
    <button
      type="button"
      className={cx(
        "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border px-4.5 font-semibold max-md:px-3 transition-colors duration-150",
        "disabled:cursor-not-allowed disabled:border-edge disabled:bg-subtle disabled:text-control",
        buttonStyles[variant],
        className,
      )}
      {...props}
    />
  );
}

export function Card({
  danger,
  className,
  ...props
}: ComponentProps<"section"> & { danger?: boolean }) {
  return (
    <section
      className={cx(
        "min-w-0 rounded-lg border bg-white p-4 md:px-6 md:py-5",
        danger ? "border-bad-line" : "border-line",
        className,
      )}
      {...props}
    />
  );
}

export function CardHead({
  id,
  title,
  sub,
  danger,
  children,
}: {
  id?: string;
  title: ReactNode;
  sub?: ReactNode;
  danger?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
      <div className="min-w-0">
        <h2 id={id} className={cx("text-base font-semibold wrap-anywhere", danger && "text-bad")}>
          {title}
        </h2>
        {sub && <div className="text-sm text-muted">{sub}</div>}
      </div>
      {children}
    </div>
  );
}

export type Tone = "ok" | "info" | "alert" | "neutral";
const badgeStyles: Record<Tone, string> = {
  ok: "bg-ok-soft text-ok-deep",
  info: "bg-info-soft text-info-deep",
  alert: "bg-alert-soft text-alert-deep",
  neutral: "bg-hover text-body",
};
export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={cx(
        "inline-block rounded px-2 py-0.5 text-xs font-semibold whitespace-nowrap",
        badgeStyles[tone],
      )}
    >
      {children}
    </span>
  );
}

const alertStyles = {
  error: "border-bad-line bg-bad-soft text-bad",
  warn: "border-warn-line bg-warn-soft text-warn",
  info: "border-info-line bg-info-soft text-info-deep",
  success: "border-ok-line bg-ok-soft text-ok-deep",
};
export function Alert({
  tone,
  title,
  children,
  action,
  id,
}: {
  tone: keyof typeof alertStyles;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  id?: string;
}) {
  return (
    <div
      className={cx(
        "flex flex-wrap items-center gap-x-5 gap-y-3 rounded-lg border px-4 py-3",
        alertStyles[tone],
      )}
    >
      <div id={id} role={tone === "error" ? "alert" : "status"} className="min-w-0 flex-[1_1_240px] wrap-anywhere">
        {title && <strong className="font-semibold">{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {action}
    </div>
  );
}

const control =
  "block h-11 w-full min-w-0 rounded-lg border border-control bg-white text-ink placeholder:text-control disabled:bg-subtle disabled:text-control aria-invalid:border-bad";

export function Field({
  label,
  hint,
  hintBad,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  hintBad?: boolean;
  className?: string;
  children: (id: string, hintId: string | undefined) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={cx("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      {children(id, hint ? `${id}-hint` : undefined)}
      {hint && (
        <span id={`${id}-hint`} className={cx("text-xs", hintBad ? "font-semibold text-bad" : "text-muted")}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function Input({ className, ...props }: ComponentProps<"input"> & InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx(control, "px-3.5 read-only:bg-subtle", className)} {...props} />;
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cx("relative", className)}>
      <select className={cx(control, "appearance-none truncate pr-10 pl-3.5")} {...props} />
      <Chevron d="M2 4l4 4 4-4" className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2" />
    </div>
  );
}

export function Chevron({ d, className }: { d: string; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx("shrink-0 text-muted", className)}
    >
      <path d={d} />
    </svg>
  );
}

export function Checkbox({ children, ...props }: ComponentProps<"input"> & { children: ReactNode }) {
  return (
    <label className="flex min-h-11 items-center gap-2.5">
      <input type="checkbox" className="size-4.5 shrink-0 accent-ok" {...props} />
      <span>{children}</span>
    </label>
  );
}

export function Switch({
  checked,
  busy,
  ...props
}: Omit<ComponentProps<"button">, "children"> & { checked: boolean; busy?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-disabled={busy || undefined}
      className="group inline-flex h-11 shrink-0 items-center rounded-lg disabled:cursor-not-allowed disabled:opacity-60"
      {...props}
    >
      <span
        className={cx(
          "relative block h-6.5 w-11.5 rounded-full transition-colors duration-150",
          checked ? "bg-ok" : "bg-control",
        )}
      >
        <span
          className={cx(
            "absolute top-0.75 left-0.75 size-5 rounded-full bg-white transition-transform duration-150",
            checked && "translate-x-5",
          )}
        />
      </span>
    </button>
  );
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex w-max max-w-full overflow-hidden rounded-lg border border-edge bg-white">
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className="min-h-11 flex-auto px-4 text-body hover:bg-hover focus-visible:-outline-offset-2 aria-pressed:bg-ink aria-pressed:font-semibold aria-pressed:text-white max-md:px-2.5 max-md:text-sm"
        >
          {text}
        </button>
      ))}
    </div>
  );
}

// Trên điện thoại hộp thoại bám cạnh dưới để ngón cái với tới nút.
export function Modal({
  open,
  onClose,
  title,
  busy,
  onCloseAutoFocus,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  busy?: boolean;
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 animate-fade bg-ink/50" />
        <Dialog.Content
          data-modal=""
          aria-describedby={undefined}
          onCloseAutoFocus={onCloseAutoFocus}
          className="fixed z-50 flex max-h-[90dvh] animate-rise flex-col gap-4 overflow-y-auto bg-white p-4 pb-7 shadow-[0_16px_48px_rgb(15_23_42/0.24)] max-md:inset-x-0 max-md:bottom-0 max-md:rounded-t-2xl md:inset-x-0 md:top-[16dvh] md:mx-auto md:w-full md:max-w-lg md:rounded-xl md:p-6"
        >
          <Dialog.Title className="text-lg font-semibold tracking-tight">{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ModalActions({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2.5 md:flex-row md:justify-end">{children}</div>
  );
}

export type TipItem = { term: string; description: string };
export function InfoTip({
  label,
  text,
  items,
  button,
}: {
  label: string;
  text?: string;
  items?: readonly TipItem[];
  button?: string;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        {button ? (
          <Button>{button}</Button>
        ) : (
          <button
            type="button"
            aria-label={`Giải thích: ${label}`}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-current text-xs font-semibold"
          >
            ?
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={label}
          sideOffset={8}
          collisionPadding={12}
          className="z-50 max-h-[min(28rem,var(--radix-popover-content-available-height))] w-96 max-w-[calc(100vw-24px)] animate-fade overflow-y-auto rounded-lg border border-line bg-white p-4 text-sm font-normal text-body shadow-[0_12px_32px_rgb(15_23_42/0.18)]"
        >
          <strong className="font-semibold text-ink">{label}</strong>
          {text && <p className="mt-1.5">{text}</p>}
          {items && (
            <dl className="mt-3 flex flex-col gap-3">
              {items.map((item) => (
                <div key={item.term}>
                  <dt className="font-semibold text-ink">{item.term}</dt>
                  <dd>{item.description}</dd>
                </div>
              ))}
            </dl>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function Skeleton({ label, rows = 4 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="flex flex-col gap-4 py-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={cx("h-4 rounded bg-line", ["w-11/12", "w-3/4", "w-10/12", "w-2/3"][i % 4])} />
      ))}
    </div>
  );
}

export function Pager({
  page,
  pageSize,
  hasMore,
  setPage,
  setPageSize,
}: {
  page: number;
  pageSize: number;
  hasMore: boolean;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
}) {
  const arrow =
    "flex size-11 items-center justify-center rounded-lg border border-edge bg-white hover:bg-hover disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-60";
  return (
    <div className="flex items-center justify-between gap-3 pt-4">
      <div className="flex items-center gap-2.5 text-sm text-muted">
        <span aria-hidden="true">
          Số dòng<span className="max-md:hidden"> mỗi trang</span>
        </span>
        <Select
          aria-label="Số dòng mỗi trang"
          className="w-20"
          value={pageSize}
          onChange={(e) => {
            setPageSize(Number(e.target.value));
            setPage(0);
          }}
        >
          <option value="5">5</option>
          <option value="10">10</option>
        </Select>
      </div>
      <div className="flex items-center gap-3 text-sm max-md:gap-2">
        <button type="button" className={arrow} aria-label="Trang trước" disabled={page === 0} onClick={() => setPage(page - 1)}>
          <Chevron d="M8 2L4 6l4 4" />
        </button>
        <span aria-live="polite">Trang {page + 1}</span>
        <button type="button" className={arrow} aria-label="Trang sau" disabled={!hasMore} onClick={() => setPage(page + 1)}>
          <Chevron d="M4 2l4 4-4 4" />
        </button>
      </div>
    </div>
  );
}

// Màn hình hẹp: mỗi dòng thành khối hai cột. display:grid làm mất vai trò bảng nên khai báo lại role.
export function Table({
  label,
  cols,
  children,
}: {
  label: string;
  cols: readonly (readonly [string, string])[];
  children: ReactNode;
}) {
  return (
    <table role="table" aria-label={label} className="w-full table-fixed text-left max-md:block">
      <thead role="rowgroup" className="max-md:sr-only">
        <tr role="row">
          {cols.map(([name, width]) => (
            <th key={name} role="columnheader" scope="col" className={cx("border-b border-line pr-3 pb-2.5 text-xs font-medium text-muted", width)}>
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="max-md:block">{children}</tbody>
    </table>
  );
}

export function Row({ selected, ...props }: ComponentProps<"tr"> & { selected?: boolean }) {
  return (
    <tr
      role="row"
      className={cx(
        "max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-3 max-md:border-b max-md:border-line max-md:py-3 max-md:last:border-0 md:[&:last-child>td]:border-0",
        selected === undefined && "max-md:first:pt-0 max-md:last:pb-0",
        selected && "bg-hover",
      )}
      {...props}
    />
  );
}

const cellSpots = {
  main: "max-md:col-start-1",
  sub: "max-md:col-start-1 max-md:text-xs",
  end: "max-md:col-start-2 max-md:row-start-1 max-md:row-span-3 max-md:max-w-40 max-md:self-center max-md:text-right",
};
export function Cell({ at, className, ...props }: ComponentProps<"td"> & { at: keyof typeof cellSpots }) {
  return (
    <td
      role="cell"
      className={cx("min-w-0 align-middle wrap-anywhere max-md:block md:border-b md:border-line md:py-3 md:pr-3", cellSpots[at], className)}
      {...props}
    />
  );
}

export const Sub = ({ className, ...props }: ComponentProps<"span">) => (
  <span className={cx("block text-xs text-muted", className)} {...props} />
);

export function Facts({ items }: { items: (readonly [string, ReactNode] | false | "" | null | undefined)[] }) {
  return (
    <dl>
      {items.filter((item) => !!item).map(([term, value]) => (
        <div key={term} className="flex gap-4 border-t border-line py-2.5 first:border-0 first:pt-0 last:pb-0">
          <dt className="w-28 shrink-0 text-muted md:w-36">{term}</dt>
          <dd className="min-w-0 wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Hash({ label, children }: { label: string; children: string }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <code className="mt-1 block rounded-md border border-line bg-subtle px-2.5 py-2 font-mono text-xs break-all">{children}</code>
    </div>
  );
}

export function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className={cx("flex flex-wrap items-center justify-between gap-3 lg:min-h-11.5", !children && "max-lg:sr-only")}>
      <h1 className="text-xl font-semibold tracking-tight max-lg:sr-only">{title}</h1>
      {children}
    </div>
  );
}
