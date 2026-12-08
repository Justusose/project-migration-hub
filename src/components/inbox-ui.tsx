import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreVertical, X } from "lucide-react";
import { getChannelAccent, getInitials } from "@/lib/inbox-helpers";

export function CustomerAvatar({
  name,
  channel,
  size = "md",
}: {
  name: string;
  channel: string;
  size?: "sm" | "md" | "lg";
}) {
  const accent = getChannelAccent(channel);
  const dims =
    size === "lg" ? "h-16 w-16 text-xl" : size === "sm" ? "h-9 w-9 text-xs" : "h-11 w-11 text-sm";
  const badgeDims =
    size === "lg"
      ? "h-5 min-w-5 px-1 text-[10px]"
      : size === "sm"
        ? "h-3.5 min-w-3.5 px-0.5 text-[8px]"
        : "h-4 min-w-4 px-0.5 text-[9px]";

  return (
    <div className="relative inline-flex shrink-0">
      <div
        aria-hidden="true"
        className={`${dims} flex items-center justify-center rounded-full bg-[#F2EEFE] font-bold text-[#4C26DC]`}
      >
        {getInitials(name)}
      </div>
      <span
        aria-hidden="true"
        title={channel}
        className={`absolute -bottom-0.5 -right-0.5 flex items-center justify-center rounded-full border-2 border-white font-bold leading-none text-white ${accent.badgeBg} ${badgeDims}`}
      >
        {accent.shortLabel}
      </span>
    </div>
  );
}

export interface OptionMenuItem {
  id: string;
  label: string;
  icon?: ReactNode | undefined;
  active?: boolean | undefined;
  disabled?: boolean | undefined;
  tone?: "default" | "danger" | undefined;
  onSelect: () => void;
}

export function OptionMenu({
  label,
  items,
  align = "right",
  buttonClassName,
  icon,
}: {
  label: string;
  items: OptionMenuItem[];
  align?: "left" | "right";
  buttonClassName?: string | undefined;
  icon?: ReactNode | undefined;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
        className={
          buttonClassName ||
          "inline-flex h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded-xl border border-transparent text-[#524E6E] transition-colors hover:bg-[#F7F6FC] hover:text-[#16132B]"
        }
      >
        {icon || <MoreVertical size={18} aria-hidden="true" />}
      </button>

      {open && (
        <div
          role="menu"
          aria-label={label}
          className={`absolute top-full z-40 mt-1.5 min-w-[220px] max-w-[260px] rounded-2xl border border-[#E5E2F5] bg-white p-1.5 shadow-xl ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className={`flex min-h-[42px] w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition-colors disabled:opacity-50 ${
                item.tone === "danger"
                  ? "text-[#B42318] hover:bg-[#FEF3F2]"
                  : item.active
                    ? "bg-[#F2EEFE] font-semibold text-[#4C26DC]"
                    : "text-[#16132B] hover:bg-[#F7F6FC]"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                {item.icon && <span className="shrink-0 opacity-80">{item.icon}</span>}
                <span className="truncate">{item.label}</span>
              </span>
              {item.active && (
                <span className="text-[11px] font-bold text-[#6039F5]" aria-hidden="true">
                  ✓
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function ResponsiveSheet({
  open,
  title,
  subtitle,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string | undefined;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#16132B]/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-[#E5E2F5] bg-white shadow-2xl sm:max-w-md sm:rounded-2xl"
      >
        <div className="flex justify-center pt-2.5 pb-1 sm:hidden" aria-hidden="true">
          <div className="h-1.5 w-10 rounded-full bg-[#D8D3EE]" />
        </div>
        <div className="flex items-start justify-between gap-3 border-b border-[#F1EFF9] px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-[#16132B]">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-[#524E6E]">{subtitle}</p>}
          </div>
          <button
            type="button"
            aria-label={`Close ${title}`}
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] text-[#524E6E] hover:text-[#16132B]"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}
