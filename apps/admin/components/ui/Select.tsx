"use client";

import {
  Children,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";

export type SelectOption = {
  value: string;
  label: ReactNode;
  /** Texto puro p/ busca por digitação (default: label quando string). */
  text?: string;
  disabled?: boolean;
};

/** Evento sintético compatível com `onChange` de `<select>` nativo. */
type CompatChangeEvent = { target: { value: string } };

type SelectProps = {
  id?: string;
  value?: string;
  /** API nova: recebe o valor direto. */
  onValueChange?: (value: string) => void;
  /** Compat com `<select>` nativo: recebe `{ target: { value } }`. */
  onChange?: (e: CompatChangeEvent) => void;
  /** API nova: lista de opções. */
  options?: SelectOption[];
  /** Compat: `<option>`s como children. */
  children?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  name?: string;
  mono?: boolean;
};

/** Normaliza `options` ou children `<option>`/`<optgroup>` em uma lista plana. */
function collectOptions(options: SelectOption[] | undefined, children: ReactNode): SelectOption[] {
  if (options) return options;
  const out: SelectOption[] = [];
  Children.toArray(children).forEach((child) => {
    if (!isValidElement(child)) return;
    if (child.type === "option") {
      const p = child.props as {
        value?: string | number;
        children?: ReactNode;
        disabled?: boolean;
      };
      const label = p.children;
      out.push({
        value: String(p.value ?? (typeof label === "string" ? label : "")),
        label,
        text: typeof label === "string" ? label : undefined,
        disabled: p.disabled,
      });
    } else if (child.type === "optgroup") {
      const p = child.props as { children?: ReactNode };
      out.push(...collectOptions(undefined, p.children));
    }
  });
  return out;
}

const TRIGGER_BASE = cn(
  "w-full min-h-[44px] px-3 rounded-base text-body text-text1 text-left",
  "flex items-center justify-between gap-2",
  "bg-bg2 border border-line2 transition-colors duration-100",
  "hover:border-line3 disabled:opacity-45 disabled:cursor-not-allowed",
  "aria-invalid:border-danger focus-ring",
);

/**
 * Select 100% customizado (listbox ARIA, sem `<select>` nativo):
 * botão `combobox` + popover portalizado (não é clipado por overflow do
 * dialog), navegação por setas/Home/End/Enter/Esc/Tab, busca por digitação
 * e destaque da opção ativa via `aria-activedescendant`.
 *
 * Aceita duas APIs:
 * - nova: `options` + `onValueChange`;
 * - compat: children `<option>` + `onChange({ target: { value } })`.
 */
export function Select({
  id,
  value,
  onValueChange,
  onChange,
  options,
  children,
  placeholder = "Selecionar…",
  disabled,
  required,
  className,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  mono,
}: SelectProps) {
  const autoId = useId();
  const selectId = id ?? `select-${autoId}`;
  const listId = `${selectId}-listbox`;
  const optId = (i: number) => `${selectId}-opt-${i}`;

  const items = collectOptions(options, children);
  const selectedIndex = items.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? items[selectedIndex] : undefined;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; up: boolean; maxH: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const typeahead = useRef({ buffer: "", at: 0 });

  function openList() {
    if (disabled) return;
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }

  function commit(index: number) {
    const opt = items[index];
    if (!opt || opt.disabled) return;
    onValueChange?.(opt.value);
    onChange?.({ target: { value: opt.value } });
    setOpen(false);
    triggerRef.current?.focus();
  }

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  // Posição do popover (fixed, flip p/ cima quando falta espaço).
  useEffect(() => {
    if (!open) return;
    const update = () => {
      const el = triggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 16;
      const above = r.top - 16;
      const up = below < 240 && above > below;
      const maxH = Math.min(288, Math.max(120, up ? above : below));
      setPos({ top: up ? r.top - 6 : r.bottom + 6, left: r.left, width: r.width, up, maxH });
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open]);

  // Dismiss por clique fora.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || listRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  // Mantém a opção ativa visível.
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  function move(delta: number) {
    if (items.length === 0) return;
    let next = active;
    for (let i = 0; i < items.length; i++) {
      next = (next + delta + items.length) % items.length;
      if (!items[next]?.disabled) break;
    }
    setActive(next);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        openList();
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        move(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        move(-1);
        break;
      case "Home":
        e.preventDefault();
        setActive(0);
        break;
      case "End":
        e.preventDefault();
        setActive(items.length - 1);
        break;
      case "Enter":
        e.preventDefault();
        commit(active);
        break;
      case " ":
        e.preventDefault();
        commit(active);
        break;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        break;
      case "Tab":
        setOpen(false);
        break;
      default: {
        if (e.key.length !== 1) return;
        const now = Date.now();
        const t = typeahead.current;
        t.buffer = now - t.at > 600 ? e.key.toLowerCase() : t.buffer + e.key.toLowerCase();
        t.at = now;
        const idx = items.findIndex(
          (o) => !o.disabled && (o.text ?? (typeof o.label === "string" ? o.label : "")).toLowerCase().startsWith(t.buffer),
        );
        if (idx >= 0) setActive(idx);
      }
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        id={selectId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? optId(active) : undefined}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid || undefined}
        aria-required={required || undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={cn(TRIGGER_BASE, mono && "font-mono text-[0.85em] tnum", className)}
      >
        <span className={cn("truncate", !selected && "text-text3")}>{selected ? selected.label : placeholder}</span>
        <ChevronDown
          size={16}
          strokeWidth={1.75}
          aria-hidden="true"
          className={cn("shrink-0 text-text2 transition-transform duration-150", open && "rotate-180")}
        />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-labelledby={selectId}
            tabIndex={-1}
            style={{
              position: "fixed",
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxH,
              transform: pos.up ? "translateY(-100%)" : undefined,
              zIndex: 70,
            }}
            className={cn(
              "overflow-y-auto overscroll-contain rounded-base border border-line1 bg-bg2 p-1 shadow-3",
              "animate-[fade-in_160ms_ease-out]",
            )}
          >
            {items.length === 0 && <p className="m-0 px-2.5 py-2 text-callout text-text2">Sem opções.</p>}
            {items.map((o, i) => {
              const isSelected = o.value === value;
              const isActive = i === active;
              return (
                <div
                  key={`${o.value}-${i}`}
                  id={optId(i)}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={o.disabled || undefined}
                  data-index={i}
                  onPointerEnter={() => !o.disabled && setActive(i)}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => commit(i)}
                  className={cn(
                    "flex min-h-[40px] cursor-pointer items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-body",
                    o.disabled && "cursor-not-allowed opacity-45",
                    isActive && !o.disabled ? "bg-bg1 text-text1" : "text-text1",
                    isSelected && "font-semibold",
                  )}
                >
                  <span className="min-w-0 truncate">{o.label}</span>
                  {isSelected && <Check size={16} strokeWidth={2} aria-hidden="true" className="shrink-0 text-accent" />}
                </div>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
