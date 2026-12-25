"use client";

import {
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { Eye, EyeOff, Minus, Plus, Upload, X } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * Field + inputs DS v1 (DS §9): label 600 → input opaco 44px → hint → erro inline.
 * Ordem canônica travada; erro sempre com `role="alert"`.
 * Dinheiro/IDs/MFA: `mono` + `tnum`.
 * `Select` mora em `./Select` (100% customizado) e é re-exportado aqui por compat.
 */

export { Select, type SelectOption } from "./Select";

const INPUT_BASE = cn(
  "w-full min-h-[44px] px-3 rounded-base font-inherit text-body text-text1",
  "bg-bg2 border border-line2 placeholder:text-text3",
  "transition-colors duration-100 hover:border-line3",
  "disabled:opacity-45 disabled:cursor-not-allowed",
  "aria-invalid:border-danger",
  "focus-ring",
);

const MONO = "font-mono text-[0.85em] tnum";

/** Erro inline: `--danger` no light, `#ff9a9e` no dark (DS §3). */
const ERROR_TEXT = "text-danger dark:text-[#ff9a9e]";

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
  required,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: React.ReactNode;
  htmlFor?: string;
  required?: boolean;
}) {
  const fallbackId = useId();
  const errorId = `${htmlFor ?? fallbackId}-error`;
  return (
    <div className="mb-4">
      <label htmlFor={htmlFor} className="block mb-1 font-semibold text-headline text-text1">
        {label}
        {required && (
          <span aria-hidden="true" className="ml-0.5 text-danger">
            *
          </span>
        )}
      </label>
      {children}
      {hint && !error && <p className="mt-1 text-callout text-text2">{hint}</p>}
      {error && (
        <p id={errorId} className={cn("mt-1 text-callout", ERROR_TEXT)} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function Input({
  className,
  mono,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }) {
  return <input className={cn(INPUT_BASE, mono && MONO, className)} {...props} />;
}

export function PasswordInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input
        {...props}
        type={show ? "text" : "password"}
        autoComplete={props.autoComplete ?? "current-password"}
        className={cn("pr-[3.2rem]", props.className)}
      />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? "Ocultar senha" : "Mostrar senha"}
        aria-pressed={show}
        title={show ? "Ocultar senha" : "Mostrar senha"}
        className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-base text-text2 hover:text-text1 focus-ring"
      >
        {show ? <EyeOff size={20} strokeWidth={1.75} aria-hidden="true" /> : <Eye size={20} strokeWidth={1.75} aria-hidden="true" />}
      </button>
    </div>
  );
}

export function Textarea({
  className,
  rows = 3,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={rows} className={cn(INPUT_BASE, "py-2 resize-y", className)} {...props} />;
}

const CODE_LENGTH = 6;

/**
 * CodeInput MFA (DS §9): mono, filtra `\D`, aceita colar, auto-submit aos 6.
 * `onComplete` dispara exatamente uma vez por preenchimento válido.
 */
export function CodeInput({
  value,
  onChange,
  onComplete,
  length = CODE_LENGTH,
  id = "mfa-code",
  autoFocus = false,
  disabled = false,
  label = "Código de 6 dígitos",
}: {
  value: string;
  onChange: (digits: string) => void;
  onComplete?: (digits: string) => void;
  length?: number;
  id?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  label?: string;
}) {
  const onlyDigits = (v: string) => v.replace(/\D/g, "").slice(0, length);

  return (
    <Input
      id={id}
      mono
      aria-label={label}
      inputMode="numeric"
      autoComplete="one-time-code"
      placeholder={"•".repeat(length)}
      required
      autoFocus={autoFocus}
      disabled={disabled}
      value={value}
      onChange={(e) => {
        const digits = onlyDigits(e.target.value);
        onChange(digits);
        if (digits.length === length) onComplete?.(digits);
      }}
      onPaste={(e) => {
        const text = e.clipboardData.getData("text");
        if (!text) return;
        e.preventDefault();
        const digits = onlyDigits(text);
        onChange(digits);
        if (digits.length === length) onComplete?.(digits);
      }}
      className="text-mfa-code text-center tracking-[0.3em]"
    />
  );
}

/**
 * NumberInput 100% customizado: `inputMode` numérico sem spinners nativos,
 * com stepper −/+ próprio (44px cada). Compat: `onChange` recebe
 * `{ target: { value } }`, então handlers de `Input` continuam funcionando.
 */
export function NumberInput({
  id,
  value,
  onChange,
  onValueChange,
  min,
  max,
  step = 1,
  disabled,
  mono,
  placeholder,
  className,
  autoFocus,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  required,
}: {
  id?: string;
  value: string | number;
  onChange?: (e: { target: { value: string } }) => void;
  onValueChange?: (value: string) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  mono?: boolean;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  required?: boolean;
}) {
  const emit = (raw: string) => {
    onValueChange?.(raw);
    onChange?.({ target: { value: raw } });
  };
  const clamp = (n: number) => {
    let v = n;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    return v;
  };
  const nudge = (dir: 1 | -1) => {
    const current = Number(String(value).replace(",", ".")) || 0;
    const next = clamp(current + dir * step);
    emit(String(next));
  };

  return (
    <div
      className={cn(
        "flex w-full overflow-hidden rounded-base border border-line2 bg-bg2",
        "transition-colors duration-100 focus-within:hover:border-line3 hover:border-line3",
        "has-[[aria-invalid='true']]:border-danger",
        disabled && "cursor-not-allowed opacity-45",
        className,
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="Diminuir"
        title="Diminuir"
        disabled={disabled || (min !== undefined && Number(value) <= min)}
        onClick={() => nudge(-1)}
        className="flex h-11 w-11 shrink-0 items-center justify-center border-r border-line1 text-text2 transition-colors hover:bg-bg1 hover:text-text1 disabled:cursor-not-allowed disabled:opacity-40 focus-ring"
      >
        <Minus size={16} strokeWidth={2} aria-hidden="true" />
      </button>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={disabled}
        required={required}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid || undefined}
        onChange={(e) => emit(e.target.value)}
        className={cn(
          "min-h-[44px] min-w-0 flex-1 bg-transparent px-2 text-center text-body text-text1",
          "placeholder:text-text3 focus:outline-none",
          mono && MONO,
        )}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="Aumentar"
        title="Aumentar"
        disabled={disabled || (max !== undefined && Number(value) >= max)}
        onClick={() => nudge(1)}
        className="flex h-11 w-11 shrink-0 items-center justify-center border-l border-line1 text-text2 transition-colors hover:bg-bg1 hover:text-text1 disabled:cursor-not-allowed disabled:opacity-40 focus-ring"
      >
        <Plus size={16} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * FileInput 100% customizado: input nativo invisível (semântica/teclado),
 * área tracejada própria com drag & drop, nome do arquivo escolhido e limpar.
 */
export function FileInput({
  id,
  accept,
  onChange,
  onFile,
  disabled,
  hint,
  className,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  required,
  label = "Arraste um arquivo ou escolha do dispositivo",
}: {
  id?: string;
  accept?: string;
  onChange?: (e: { target: { files: FileList | null; value: string } }) => void;
  onFile?: (file: File | null) => void;
  disabled?: boolean;
  hint?: string;
  className?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  required?: boolean;
  label?: string;
}) {
  const autoId = useId();
  const inputId = id ?? `file-${autoId}`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);

  function accept_(f: File | null) {
    setFile(f);
    onFile?.(f);
    onChange?.({ target: { files: f ? ({ 0: f, length: 1, item: () => f } as unknown as FileList) : null, value: f ? f.name : "" } });
  }

  return (
    <div className={className}>
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={accept}
        disabled={disabled}
        required={required}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid || undefined}
        className="sr-only"
        onChange={(e) => accept_(e.target.files?.[0] ?? null)}
      />
      <div
        onDragOver={(e) => {
          if (disabled) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          if (disabled) return;
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files?.[0] ?? null;
          if (f) accept_(f);
        }}
        className={cn(
          "flex flex-col items-center justify-center gap-1 rounded-card border border-dashed px-4 py-4 text-center",
          "transition-colors duration-150",
          dragging ? "border-accent bg-accentsoft" : "border-line2 bg-bg2",
          disabled && "opacity-45",
        )}
      >
        {file ? (
          <div className="flex w-full items-center justify-center gap-2">
            <span className="min-w-0 truncate text-callout text-text1" title={file.name}>
              {file.name}
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                accept_(null);
                if (inputRef.current) inputRef.current.value = "";
              }}
              aria-label="Remover arquivo"
              title="Remover arquivo"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-base text-text2 hover:bg-bg1 hover:text-text1 focus-ring"
            >
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <label
            htmlFor={inputId}
            className={cn(
              "flex cursor-pointer flex-col items-center gap-1 text-callout text-text2",
              disabled && "cursor-not-allowed",
            )}
          >
            <Upload size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>{label}</span>
            {hint && <span className="text-caption text-text3">{hint}</span>}
          </label>
        )}
      </div>
    </div>
  );
}
