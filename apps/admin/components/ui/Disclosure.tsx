"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * Disclosure 100% customizado (substitui `<details>/<summary>`):
 * botão com `aria-expanded`/`aria-controls` + região animada por
 * `grid-template-rows` (só abre/fecha com transição, sem medir altura em JS).
 */
export function Disclosure({
  summary,
  children,
  defaultOpen = false,
  className,
  summaryClassName,
  id,
}: {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  summaryClassName?: string;
  id?: string;
}) {
  const autoId = useId();
  const panelId = `${id ?? autoId}-panel`;
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className={className}>
      <button
        type="button"
        id={id}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "flex min-h-[44px] w-full items-center justify-between gap-2 rounded-base text-left text-callout font-semibold text-text1",
          "transition-colors duration-100 hover:text-accent focus-ring",
          summaryClassName,
        )}
      >
        <span className="min-w-0">{summary}</span>
        <ChevronDown
          size={16}
          strokeWidth={1.75}
          aria-hidden="true"
          className={cn("shrink-0 text-text2 transition-transform duration-200", open && "rotate-180")}
        />
      </button>
      <div
        id={panelId}
        role="region"
        aria-labelledby={id}
        className={cn(
          "grid transition-[grid-template-rows] duration-200 ease-out",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="overflow-hidden">{children}</div>
      </div>
    </div>
  );
}
