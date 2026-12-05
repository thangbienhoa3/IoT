import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { InfoIcon } from "./icons.js";

export type InfoTipItem = {
  term: string;
  description: string;
};

type InfoTipProps = {
  label: string;
  text?: string;
  items?: readonly InfoTipItem[];
  buttonLabel?: string;
};

type TipCoords = {
  top: number;
  left: number;
  placement: "top" | "bottom";
  arrowLeft: number;
};

export function InfoTip({ label, text, items, buttonLabel }: InfoTipProps) {
  const tipId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<TipCoords | null>(null);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;
    const gap = 8;
    const fallbackWidth = items ? Math.min(380, vw - margin * 2) : Math.min(312, vw - margin * 2);
    const popWidth = popoverRef.current?.offsetWidth ?? fallbackWidth;
    const popHeight = popoverRef.current?.offsetHeight ?? (items ? 240 : 100);

    const triggerCenterX = rect.left + rect.width / 2;
    let left = triggerCenterX - popWidth / 2;
    if (left < margin) left = margin;
    if (left + popWidth > vw - margin) {
      left = Math.max(margin, vw - margin - popWidth);
    }

    const spaceBelow = vh - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    const placement: "top" | "bottom" =
      spaceBelow >= popHeight || spaceBelow >= spaceAbove ? "bottom" : "top";
    const top =
      placement === "bottom"
        ? Math.min(vh - margin - popHeight, rect.bottom + gap)
        : Math.max(margin, rect.top - gap - popHeight);

    const arrowLeft = Math.max(
      14,
      Math.min(popWidth - 14, triggerCenterX - left),
    );
    setCoords({ top, left, placement, arrowLeft });
  }, [items]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    updatePosition();
    const raf = window.requestAnimationFrame(updatePosition);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  return (
    <span className="info-tip-anchor">
      <button
        ref={triggerRef}
        type="button"
        className={`info-tip-btn${buttonLabel ? " info-tip-labeled" : ""}${open ? " active" : ""}`}
        aria-label={buttonLabel ? undefined : `Giải thích: ${label}`}
        aria-expanded={open}
        aria-controls={open ? tipId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((current) => !current);
        }}
      >
        <InfoIcon width={15} height={15} />
        {buttonLabel && <span>{buttonLabel}</span>}
      </button>
      {open &&
        createPortal(
          <div
            ref={popoverRef}
            id={tipId}
            role="region"
            aria-label={label}
            className={`info-tip-popover${items ? " info-tip-wide" : ""} info-tip-${coords?.placement ?? "bottom"}`}
            style={
              coords
                ? { top: `${coords.top}px`, left: `${coords.left}px` }
                : { top: "-9999px", left: "-9999px", visibility: "hidden" }
            }
          >
            <span
              className="info-tip-arrow"
              aria-hidden="true"
              style={coords ? { left: `${coords.arrowLeft}px` } : undefined}
            />
            <div className="info-tip-head">
              <strong className="info-tip-title">{label}</strong>
              <button
                type="button"
                className="info-tip-close"
                aria-label="Đóng giải thích"
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                ×
              </button>
            </div>
            {text && <p className="info-tip-body">{text}</p>}
            {items && items.length > 0 && (
              <dl className="info-tip-list">
                {items.map((item) => (
                  <div key={item.term} className="info-tip-item">
                    <dt>{item.term}</dt>
                    <dd>{item.description}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>,
          document.body,
        )}
    </span>
  );
}
