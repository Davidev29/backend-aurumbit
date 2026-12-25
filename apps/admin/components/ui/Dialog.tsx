"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { backdropVar, fadeScale } from "@/lib/motion";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

type DialogSize = "sm" | "md" | "lg" | "xl";

const SIZE_CLASS: Record<DialogSize, string> = {
  sm: "max-w-[24rem]",
  md: "max-w-[36rem]",
  lg: "max-w-[48rem]",
  xl: "max-w-[64rem]",
};

/**
 * Pilha de diálogos abertos (mais recente no topo). Só o topo responde a Esc
 * e só ele trava o scroll do documento. Escopo módulo: a app é client-only.
 */
const dialogStack: symbol[] = [];

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.offsetWidth > 0 || el.offsetHeight > 0 || el === document.activeElement,
  );
}

/**
 * Dialog DS v1 (DS §9): header/body/footer, foco inicial síncrono, Esc,
 * backdrop scrim (sem blur), trava em `pending`.
 *
 * Comportamento de abertura/fechamento (v2):
 * - foco inicial síncrono (primeiro campo, senão fechar);
 * - foco preso no painel (`Tab`/`Shift+Tab` ciclam dentro do diálogo);
 * - `Esc` fecha só o diálogo do topo da pilha (diálogos aninhados seguros);
 * - foco devolvido ao elemento que abriu o diálogo ao fechar;
 * - scroll da página travado enquanto existir qualquer diálogo aberto;
 * - renderizado em portal no `document.body` (sem clipping por overflow do pai);
 * - transições `fadeScale` (240ms entrada / 180ms saída, só transform+opacity).
 *
 * Anatomia: `h2` (verbo + objeto) → contexto `.muted` → `form` →
 * erro de submit `.form-error[role=alert]` → `.dialog-actions` no footer.
 */
export function Dialog({
  open,
  onClose,
  title,
  titleId: titleIdProp,
  description,
  size = "md",
  material = "opaque",
  children,
  footer,
  pending,
  initialFocus = "first-field",
  fixedContent,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Compat (`licencas/Modal`): prefixo do `id` do título. */
  titleId?: string;
  /** Contexto curto anunciado junto do título (liga ao `aria-describedby`). */
  description?: string;
  size?: DialogSize;
  /**
   * Material do painel: `opaque` (padrão DS §2 — fundo sólido + scrim) ou
   * `glass` (E3 Liquid Glass: surface-2 translúcido + blur 30px + sombra L3
   * em camadas; exceção aprovada p/ os modais da seção de clientes).
   */
  material?: "opaque" | "glass";
  children: React.ReactNode;
  footer?: React.ReactNode;
  pending?: boolean;
  /** Foco inicial síncrono (nunca pós-animação): primeiro campo ou fechar. */
  initialFocus?: "first-field" | "close";
  /**
   * Faixa fixa entre o título e o corpo (ex.: identidade + abas do detalhe).
   * Quando presente, o painel usa layout fixo — título, faixa e rodapé fixos,
   * só o corpo rola internamente (`overflow-y-auto`); a página atrás nunca
   * rola (trava de `body`). Sem `fixedContent`, o painel inteiro rola.
   */
  fixedContent?: React.ReactNode;
}) {
  const autoTitleId = useId();
  const titleId = titleIdProp ?? `dialog-title-${autoTitleId}`;
  const descriptionId = description ? `${titleId}-desc` : undefined;
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const stackIdRef = useRef<symbol>(Symbol("dialog"));
  const onCloseRef = useRef(onClose);
  const pendingRef = useRef(pending);
  const [mounted, setMounted] = useState(false);

  onCloseRef.current = onClose;
  pendingRef.current = pending;

  // Portal só depois do mount (SSR-safe).
  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    // Portal precisa estar montado para existir painel onde focar.
    if (!open || !mounted) return;
    const stackId = stackIdRef.current;
    const isFirst = dialogStack.length === 0;
    dialogStack.push(stackId);
    openerRef.current = document.activeElement as HTMLElement | null;

    // Foco síncrono no mount (DS §6) — primeiro campo, senão o fechar.
    if (initialFocus === "first-field") {
      const field = panelRef.current?.querySelector<HTMLElement>(
        "[data-autofocus], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [role='combobox']:not(:disabled)",
      );
      (field ?? closeRef.current)?.focus();
    } else {
      closeRef.current?.focus();
    }

    const onKey = (e: KeyboardEvent) => {
      // Diálogos aninhados: só o topo da pilha responde.
      if (dialogStack[dialogStack.length - 1] !== stackId) return;
      // Um controle interno (Select/DatePicker) já tratou o Esc.
      if (e.defaultPrevented) return;
      if (e.key === "Escape" && !pendingRef.current) {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);

    // Trava o scroll da página atrás do modal (só o corpo interno rola).
    const prevOverflow = document.body.style.overflow;
    if (isFirst) document.body.style.overflow = "hidden";

    return () => {
      window.removeEventListener("keydown", onKey);
      const idx = dialogStack.indexOf(stackId);
      if (idx >= 0) dialogStack.splice(idx, 1);
      if (isFirst) document.body.style.overflow = prevOverflow;
      // Devolve o foco a quem abriu (se ainda existir na página).
      const opener = openerRef.current;
      if (opener && opener.isConnected) opener.focus();
    };
  }, [open, initialFocus, mounted]);

  const fixed = fixedContent !== undefined && fixedContent !== null;

  function handleTrap(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel) return;
    const nodes = focusables(panel);
    if (nodes.length === 0) {
      e.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === panel)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  const content = (
    <AnimatePresence>
      {open && (
        <motion.div
          variants={backdropVar}
          initial="hidden"
          animate="show"
          exit="exit"
          className={cn(
            "fixed inset-0 z-50 flex justify-center px-4",
            fixed ? "items-center py-4 overflow-hidden" : "items-start pt-[15vh] pb-4 overflow-y-auto",
          )}
          style={{ background: "var(--scrim)" }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !pending) onClose();
          }}
        >
          <motion.div
            ref={panelRef}
            variants={fadeScale}
            initial="hidden"
            animate="show"
            exit="exit"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            onKeyDown={handleTrap}
            className={cn(
              "w-full rounded-modal p-5 overscroll-contain",
              fixed
                ? "flex flex-col overflow-hidden h-[70vh] max-h-[760px] min-h-[360px]"
                : "max-h-[85vh] overflow-y-auto",
              SIZE_CLASS[size],
              material === "glass" ? "glass-modal" : "bg-bg1 border border-line1 shadow-3",
            )}
          >
            <div className="flex items-start justify-between gap-3 mb-3 shrink-0">
              <div className="min-w-0">
                <h2 id={titleId} className="text-section m-0 text-text1">
                  {title}
                </h2>
                {description && (
                  <p id={descriptionId} className="m-0 mt-0.5 text-callout text-text2">
                    {description}
                  </p>
                )}
              </div>
              <button
                ref={closeRef}
                type="button"
                onClick={onClose}
                disabled={pending}
                title={pending ? "Aguarde…" : "Fechar diálogo"}
                aria-label="Fechar diálogo"
                className="w-11 h-11 -m-2 inline-flex shrink-0 items-center justify-center rounded-base text-text2 transition-colors duration-100 hover:bg-bg2 hover:text-text1 disabled:opacity-45 disabled:cursor-not-allowed focus-ring"
              >
                <X size={20} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            {fixed && <div className="shrink-0 border-b border-line1 pb-3 mb-3">{fixedContent}</div>}
            {fixed ? (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">{children}</div>
            ) : (
              <div>{children}</div>
            )}
            {footer && (
              <div
                className={cn(
                  "flex gap-2 justify-end",
                  fixed ? "shrink-0 border-t border-line1 pt-3 mt-3" : "mt-4",
                )}
              >
                {footer}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (!mounted) return null;
  return createPortal(content, document.body);
}

/** Confirmação curta sem motivo (2 estados inline). P/ ações auditadas use `DestructiveForm`. */
export function DestructiveConfirm({
  open,
  onClose,
  onConfirm,
  title,
  description,
  pending,
  confirmLabel = "Confirmar exclusão",
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  pending?: boolean;
  confirmLabel?: string;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      size="sm"
      pending={pending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending} title={pending ? "Aguarde…" : "Voltar"}>
            Voltar
          </Button>
          <Button
            variant="destructive"
            onClick={onConfirm}
            loading={pending}
            loadingLabel="Excluindo…"
            title={pending ? "Excluindo…" : confirmLabel}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-body text-text2 m-0">{description}</p>
    </Dialog>
  );
}
