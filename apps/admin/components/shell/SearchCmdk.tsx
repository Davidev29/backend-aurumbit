"use client";

import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Field";

/** Busca global — stub v1: trigger "Buscar… Ctrl+K" + Dialog md (sem Command-K completo). */
export function SearchCmdk() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Abrir busca (Ctrl+K)"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="focus-ring flex h-11 w-full items-center gap-2 rounded-base border border-line2 bg-bg2 px-3 text-callout text-text2 transition-colors duration-100 hover:border-line3 hover:text-text1"
      >
        <Search size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
        <span className="flex-1 text-left">Buscar…</span>
        <kbd className="rounded-sm border border-line2 px-1 font-mono text-caption text-text2">Ctrl+K</kbd>
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Busca global"
        description="Encontre clientes, cobranças, licenças e produtos."
        size="md"
      >
        <Input
          autoFocus
          placeholder="Buscar clientes, cobranças…"
          aria-label="Buscar"
          className="h-11"
        />
        <p className="m-0 mt-3 text-callout text-text2">
          Busca global fora do escopo da v1 — use a busca da tela de clientes.
        </p>
      </Dialog>
    </>
  );
}
