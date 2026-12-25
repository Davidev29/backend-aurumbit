"use client";

import { Check } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * Controles de escolha 100% customizados. O elemento nativo continua no DOM
 * (semântica + teclado + leitor de tela), mas invisível: a pintura é nossa,
 * via `peer-checked` / `peer-focus-visible`. Zero aparência de navegador.
 */

type Base = {
  id?: string;
  disabled?: boolean;
  className?: string;
};

export function Checkbox({
  id,
  checked,
  onChange,
  label,
  description,
  disabled,
  className,
}: Base & {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: React.ReactNode;
  description?: React.ReactNode;
}) {
  return (
    <label
      htmlFor={id}
      className={cn(
        "flex min-h-[44px] cursor-pointer select-none items-start gap-2.5 text-body text-text1",
        disabled && "cursor-not-allowed opacity-45",
        className,
      )}
    >
      <span className="relative mt-[3px] inline-flex h-5 w-5 shrink-0">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="peer absolute inset-0 z-10 m-0 h-5 w-5 cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none flex h-5 w-5 items-center justify-center rounded-[6px] border border-line3 bg-bg2",
            "transition-[background-color,border-color,box-shadow] duration-100",
            "peer-checked:border-accent peer-checked:bg-accent",
            "peer-focus-visible:shadow-[0_0_0_2px_var(--bg-1),0_0_0_4px_var(--ring)]",
            "peer-disabled:cursor-not-allowed",
          )}
        >
          <Check
            size={14}
            strokeWidth={3}
            aria-hidden="true"
            className={cn("text-accentink transition-opacity duration-100", checked ? "opacity-100" : "opacity-0")}
          />
        </span>
      </span>
      <span className="min-w-0">
        <span className="block">{label}</span>
        {description && <span className="mt-0.5 block text-callout text-text2">{description}</span>}
      </span>
    </label>
  );
}

export function RadioGroup<T extends string>({
  name,
  value,
  onChange,
  options,
  label,
  disabled,
  className,
  variant = "list",
}: Base & {
  name: string;
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: React.ReactNode; hint?: React.ReactNode }>;
  label: string;
  /** `list` (linhas) ou `cards` (cartões com borda de seleção). */
  variant?: "list" | "cards";
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("flex flex-col gap-1", className)}>
      {options.map((o) => {
        const checked = o.value === value;
        return (
          <label
            key={o.value}
            className={cn(
              "flex min-h-[44px] cursor-pointer select-none gap-2.5 text-body text-text1",
              variant === "cards"
                ? cn(
                    "items-start rounded-card border p-3 transition-colors duration-100",
                    checked ? "border-accent bg-accentsoft" : "border-line2 bg-bg2 hover:border-line3",
                  )
                : "items-center",
              disabled && "cursor-not-allowed opacity-45",
            )}
          >
            <span className={cn("relative inline-flex h-5 w-5 shrink-0", variant === "cards" && "mt-0.5")}>
              <input
                type="radio"
                name={name}
                value={o.value}
                checked={checked}
                disabled={disabled}
                onChange={() => onChange(o.value)}
                className="peer absolute inset-0 z-10 m-0 h-5 w-5 cursor-pointer opacity-0 disabled:cursor-not-allowed"
              />
              <span
                aria-hidden="true"
                className={cn(
                  "flex h-5 w-5 items-center justify-center rounded-full border border-line3 bg-bg2",
                  "transition-[background-color,border-color,box-shadow] duration-100",
                  "peer-checked:border-accent",
                  "peer-focus-visible:shadow-[0_0_0_2px_var(--bg-1),0_0_0_4px_var(--ring)]",
                )}
              >
                <span
                  className={cn(
                    "h-2.5 w-2.5 rounded-full bg-accent transition-transform duration-100",
                    checked ? "scale-100" : "scale-0",
                  )}
                />
              </span>
            </span>
            <span className="min-w-0">
              <span className={cn("block", variant === "cards" && "font-semibold")}>{o.label}</span>
              {o.hint && <span className="mt-0.5 block text-callout text-text2">{o.hint}</span>}
            </span>
          </label>
        );
      })}
    </div>
  );
}

export function Switch({
  id,
  checked,
  onChange,
  label,
  disabled,
  className,
}: Base & {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: React.ReactNode;
}) {
  const labelId = id ? `${id}-label` : undefined;
  return (
    <div className={cn("flex min-h-[44px] items-center gap-3", disabled && "opacity-45", className)}>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border p-0.5",
          "transition-colors duration-150 focus-ring disabled:cursor-not-allowed",
          checked ? "border-accent bg-accent" : "border-line3 bg-bg2",
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "h-[18px] w-[18px] rounded-full shadow-1 transition-transform duration-150",
            checked ? "translate-x-[20px] bg-accentink" : "translate-x-0 bg-text3",
          )}
        />
      </button>
      <span id={labelId} className="text-body text-text1">
        {label}
      </span>
    </div>
  );
}
