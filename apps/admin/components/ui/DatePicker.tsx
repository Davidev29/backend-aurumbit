"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * DatePicker 100% customizado (sem `input[type=date]` nativo):
 * campo de texto com máscara `dd/mm/aaaa` + popover-calendário portalizado.
 * Teclado: digitação com máscara, `↓`/clique abre, setas navegam dias,
 * PgUp/PgDn trocam mês, Enter seleciona, Esc fecha.
 * Valor externo continua ISO (`yyyy-mm-dd`), igual ao input nativo.
 */

const WEEKDAYS = ["D", "S", "T", "Q", "Q", "S", "S"];
const MONTHS = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

const pad = (n: number) => String(n).padStart(2, "0");

function toISO(y: number, m: number, d: number): string {
  return `${y}-${pad(m + 1)}-${pad(d)}`;
}

function parseISO(iso: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]) - 1;
  const d = Number(match[3]);
  const dt = new Date(y, m, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m || dt.getDate() !== d) return null;
  return { y, m, d };
}

function isoToBR(iso: string): string {
  const p = parseISO(iso);
  return p ? `${pad(p.d)}/${pad(p.m + 1)}/${p.y}` : "";
}

function maskBR(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

function brToISO(text: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!match) return null;
  const d = Number(match[1]);
  const m = Number(match[2]) - 1;
  const y = Number(match[3]);
  const dt = new Date(y, m, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m || dt.getDate() !== d) return null;
  return toISO(y, m, d);
}

function todayISO(): string {
  const t = new Date();
  return toISO(t.getFullYear(), t.getMonth(), t.getDate());
}

export function DatePicker({
  id,
  value,
  onChange,
  disabled,
  min,
  max,
  required,
  placeholder = "dd/mm/aaaa",
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  onBlur,
  className,
}: {
  id?: string;
  /** Valor ISO `yyyy-mm-dd` (mesma convenção do input nativo). */
  value: string;
  onChange: (iso: string) => void;
  disabled?: boolean;
  min?: string;
  max?: string;
  required?: boolean;
  placeholder?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  onBlur?: () => void;
  className?: string;
}) {
  const autoId = useId();
  const inputId = id ?? `date-${autoId}`;
  const [text, setText] = useState(isoToBR(value));
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(value || todayISO());
  const [view, setView] = useState(() => {
    const p = parseISO(value) ?? parseISO(todayISO())!;
    return { y: p.y, m: p.m };
  });
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => setText(isoToBR(value)), [value]);

  function openCalendar() {
    if (disabled) return;
    const p = parseISO(value) ?? parseISO(todayISO())!;
    setCursor(toISO(p.y, p.m, p.d));
    setView({ y: p.y, m: p.m });
    setOpen(true);
  }

  function closeCalendar() {
    setOpen(false);
    inputRef.current?.focus();
  }

  function select(iso: string) {
    onChange(iso);
    setText(isoToBR(iso));
    closeCalendar();
  }

  const isDisabledDay = (iso: string) => (min ? iso < min : false) || (max ? iso > max : false);

  // Posição do popover (fixed, flip p/ cima).
  useEffect(() => {
    if (!open) return;
    const update = () => {
      const el = inputRef.current?.parentElement;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const up = window.innerHeight - r.bottom < 360 && r.top > 360;
      setPos({ top: up ? r.top - 6 : r.bottom + 6, left: Math.min(r.left, window.innerWidth - 296), up });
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
      if (inputRef.current?.parentElement?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  function moveMonth(delta: number) {
    const dt = new Date(view.y, view.m + delta, 1);
    setView({ y: dt.getFullYear(), m: dt.getMonth() });
    setCursor(toISO(dt.getFullYear(), dt.getMonth(), 1));
  }

  function onGridKey(e: React.KeyboardEvent) {
    handleKey(e);
  }

  const handleKey = useCallback(
    (e: { key: string; preventDefault: () => void }) => {
      const p = parseISO(cursor) ?? parseISO(todayISO())!;
      const moveCursor2 = (deltaDays: number) => {
        const dt = new Date(p.y, p.m, p.d + deltaDays);
        const iso = toISO(dt.getFullYear(), dt.getMonth(), dt.getDate());
        setCursor(iso);
        setView({ y: dt.getFullYear(), m: dt.getMonth() });
      };
      const moveMonth2 = (delta: number) => {
        const dt = new Date(view.y, view.m + delta, 1);
        setView({ y: dt.getFullYear(), m: dt.getMonth() });
        setCursor(toISO(dt.getFullYear(), dt.getMonth(), 1));
      };
      switch (e.key) {
        case "ArrowLeft": e.preventDefault(); moveCursor2(-1); break;
        case "ArrowRight": e.preventDefault(); moveCursor2(1); break;
        case "ArrowUp": e.preventDefault(); moveCursor2(-7); break;
        case "ArrowDown": e.preventDefault(); moveCursor2(7); break;
        case "PageUp": e.preventDefault(); moveMonth2(-1); break;
        case "PageDown": e.preventDefault(); moveMonth2(1); break;
        case "Home": e.preventDefault(); setCursor(toISO(view.y, view.m, 1)); break;
        case "End": e.preventDefault(); setCursor(toISO(view.y, view.m, new Date(view.y, view.m + 1, 0).getDate())); break;
        case "Enter":
        case " ":
          e.preventDefault();
          if (!isDisabledDay(cursor)) select(cursor);
          break;
        case "Escape":
          e.preventDefault();
          setOpen(false);
          inputRef.current?.focus();
          break;
        case "Tab":
          setOpen(false);
          break;
      }
    },
    [cursor, view, min, max],
  );

  // Teclado com o calendário aberto, independente de onde está o foco.
  // Captura: Esc fecharia também o Dialog pai se propagasse.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") e.stopPropagation();
      handleKey(e);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, handleKey]);

  const firstWeekday = new Date(view.y, view.m, 1).getDay();
  const daysInMonth = new Date(view.y, view.m + 1, 0).getDate();
  const cells: Array<number | null> = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  const today = todayISO();
  const selected = value;

  return (
    <div className={cn("relative", className)}>
      <div className="relative">
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={text}
          disabled={disabled}
          required={required}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid || undefined}
          aria-required={required || undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          placeholder={placeholder}
          onChange={(e) => {
            const masked = maskBR(e.target.value);
            setText(masked);
            const iso = brToISO(masked);
            if (iso) {
              onChange(iso);
              setCursor(iso);
            }
          }}
          onBlur={() => {
            setText(isoToBR(value));
            onBlur?.();
          }}
          onClick={openCalendar}
          onKeyDown={(e) => {
            if (open) {
              onGridKey(e);
              return;
            }
            if (e.key === "ArrowDown") {
              e.preventDefault();
              openCalendar();
            }
          }}
          className={cn(
            "w-full min-h-[44px] rounded-base border border-line2 bg-bg2 px-3 pr-11 text-body text-text1",
            "transition-colors duration-100 placeholder:text-text3 hover:border-line3",
            "disabled:cursor-not-allowed disabled:opacity-45 focus-ring aria-invalid:border-danger",
          )}
        />
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          onClick={() => (open ? setOpen(false) : openCalendar())}
          aria-label="Abrir calendário"
          title="Abrir calendário"
          className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-base text-text2 hover:text-text1 focus-ring disabled:cursor-not-allowed"
        >
          <CalendarDays size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      {open &&
        pos &&
        createPortal(
          <div
            ref={popRef}
            role="dialog"
            aria-label="Escolher data"
            onKeyDown={onGridKey}
            tabIndex={-1}
            style={{
              position: "fixed",
              top: pos.top,
              left: Math.max(8, pos.left),
              transform: pos.up ? "translateY(-100%)" : undefined,
              zIndex: 70,
              width: 288,
            }}
            className="rounded-card border border-line1 bg-bg2 p-3 shadow-3 animate-[fade-in_160ms_ease-out]"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => moveMonth(-1)}
                aria-label="Mês anterior"
                title="Mês anterior"
                className="flex h-9 w-9 items-center justify-center rounded-base text-text2 hover:bg-bg1 hover:text-text1 focus-ring"
              >
                <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>
              <p className="m-0 text-headline font-semibold text-text1" aria-live="polite">
                {MONTHS[view.m]} {view.y}
              </p>
              <button
                type="button"
                onClick={() => moveMonth(1)}
                aria-label="Próximo mês"
                title="Próximo mês"
                className="flex h-9 w-9 items-center justify-center rounded-base text-text2 hover:bg-bg1 hover:text-text1 focus-ring"
              >
                <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            <div className="grid grid-cols-7 gap-0.5" role="grid" aria-label="Dias do mês">
              {WEEKDAYS.map((w, i) => (
                <span
                  key={`${w}-${i}`}
                  aria-hidden="true"
                  className="flex h-7 items-center justify-center text-micro font-semibold uppercase text-text2"
                >
                  {w}
                </span>
              ))}
              {cells.map((day, i) => {
                if (day === null) return <span key={`blank-${i}`} aria-hidden="true" />;
                const iso = toISO(view.y, view.m, day);
                const isSelected = iso === selected;
                const isToday = iso === today;
                const isCursor = iso === cursor;
                const off = isDisabledDay(iso);
                return (
                  <button
                    key={iso}
                    type="button"
                    tabIndex={-1}
                    disabled={off}
                    aria-pressed={isSelected}
                    aria-current={isToday ? "date" : undefined}
                    onClick={() => select(iso)}
                    onPointerEnter={() => setCursor(iso)}
                    className={cn(
                      "flex h-8 items-center justify-center rounded-sm text-callout tabular-nums transition-colors duration-100",
                      off && "cursor-not-allowed opacity-40",
                      isSelected
                        ? "bg-accent font-semibold text-accentink"
                        : isCursor
                          ? "bg-bg1 text-text1"
                          : "text-text1 hover:bg-bg1",
                      !isSelected && isToday && "underline decoration-accent decoration-2 underline-offset-2",
                    )}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex items-center justify-between border-t border-line1 pt-2">
              <button
                type="button"
                onClick={() => {
                  const t = todayISO();
                  setView({ y: Number(t.slice(0, 4)), m: Number(t.slice(5, 7)) - 1 });
                  setCursor(t);
                }}
                className="min-h-[32px] rounded-sm px-2 text-callout font-semibold text-accent hover:bg-bg1 focus-ring"
              >
                Hoje
              </button>
              {!required && (
                <button
                  type="button"
                  onClick={() => {
                    onChange("");
                    setText("");
                    closeCalendar();
                  }}
                  className="min-h-[32px] rounded-sm px-2 text-callout text-text2 hover:bg-bg1 hover:text-text1 focus-ring"
                >
                  Limpar
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
