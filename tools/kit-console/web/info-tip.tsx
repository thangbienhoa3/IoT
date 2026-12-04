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

type InfoTipProps = {
  label: string;
  text: string;
};

type TipCoords = {
  top: number;
  left: number;
  placement: "top" | "bottom";
  arrowLeft: number;
};

export function InfoTip({ label, text }: InfoTipProps) {
  const tipId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [coords, setCoords] = useState<TipCoords | null>(null);

  const open = pinned || hovered || focused;

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;
    const gap = 8;
    const popWidth = popoverRef.current?.offsetWidth ?? Math.min(300, vw - margin * 2);
    const popHeight = popoverRef.current?.offsetHeight ?? 96;

    const triggerCenterX = rect.left + rect.width / 2;
    let left = triggerCenterX - popWidth / 2;
    if (left < margin) left = margin;
    if (left + popWidth > vw - margin) left = Math.max(margin, vw - margin - popWidth);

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
  }, []);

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
        setPinned(false);
        setHovered(false);
        setFocused(false);
        triggerRef.current?.blur();
      }
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setPinned(false);
        setHovered(false);
        setFocused(false);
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
        className={`info-tip-btn${pinned ? " active" : ""}`}
        aria-label={`Giải thích: ${label}`}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setPinned((current) => {
            const next = !current;
            if (!next) {
              setHovered(false);
              setFocused(false);
            }
            return next;
          });
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      >
        <InfoIcon width={14} height={14} />
      </button>
      {open &&
        createPortal(
          <div
            ref={popoverRef}
            id={tipId}
            role="tooltip"
            className={`info-tip-popover info-tip-${coords?.placement ?? "bottom"}`}
            style={
              coords
                ? { top: `${coords.top}px`, left: `${coords.left}px` }
                : { top: "-9999px", left: "-9999px", visibility: "hidden" }
            }
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
          >
            <span
              className="info-tip-arrow"
              aria-hidden="true"
              style={coords ? { left: `${coords.arrowLeft}px` } : undefined}
            />
            <strong className="info-tip-title">{label}</strong>
            <p className="info-tip-body">{text}</p>
          </div>,
          document.body,
        )}
    </span>
  );
}
