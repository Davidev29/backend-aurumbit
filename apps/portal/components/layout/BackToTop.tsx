"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { ArrowUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { scrollToTop } from "@/lib/scroll";

/**
 * Botão flutuante "voltar ao topo".
 *
 * - Aparece somente a partir da **3ª seção** da landpage (HowItWorks) e some
 *   suavemente ao voltar ao início.
 * - Posicionado ao lado do botão de atendimento (chat), no canto inferior
 *   direito.
 * - `prefers-reduced-motion`: entrada/saída e rolagem instantâneas.
 */
export function BackToTop() {
  const [visible, setVisible] = useState(false);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    const main = document.querySelector("#main-content");
    const sections = main ? Array.from(main.querySelectorAll(":scope > section")) : [];
    // 3ª seção (índice 2). Se a estrutura mudar, cai no fallback por scrollY.
    const sentinel = sections.length >= 3 ? (sections[2] as HTMLElement) : null;

    let raf = 0;
    const fallbackThreshold = () => window.innerHeight * 2.2;

    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!sentinel) {
          setVisible(window.scrollY > fallbackThreshold());
        }
      });
    };

    if (!sentinel) {
      onScroll();
      window.addEventListener("scroll", onScroll, { passive: true });
      return () => {
        cancelAnimationFrame(raf);
        window.removeEventListener("scroll", onScroll);
      };
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          // Chegou na 3ª seção (ou está nela) → mostra.
          setVisible(true);
        } else if (entry.boundingClientRect.top < 0) {
          // Passou da 3ª seção → mantém visível.
          setVisible(true);
        } else {
          // Ainda antes da 3ª seção → esconde.
          setVisible(window.scrollY > fallbackThreshold());
        }
      },
      { threshold: 0, rootMargin: "0px 0px 0px 0px" }
    );
    observer.observe(sentinel);

    // Sync inicial (reload no meio da página).
    setVisible(window.scrollY + window.innerHeight * 0.5 > sentinel.offsetTop);
    window.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  return (
    <AnimatePresence>
      {visible && (
        <motion.button
          type="button"
          onClick={scrollToTop}
          aria-label="Voltar ao topo"
          title="Voltar ao topo"
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.9 }}
          animate={reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.9 }}
          transition={{ duration: reduceMotion ? 0 : 0.25, ease: [0.16, 1, 0.3, 1] }}
          className={cn(
            "btn-primary fixed bottom-5 right-24 z-[44] flex h-12 w-12 items-center justify-center rounded-full shadow-glow-sm",
            "hover:shadow-glow focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-accent/30 active:scale-95",
            "md:bottom-6 md:right-24",
            "mb-[env(safe-area-inset-bottom)] mr-[env(safe-area-inset-right)]"
          )}
        >
          <ArrowUp className="h-5 w-5" aria-hidden="true" />
        </motion.button>
      )}
    </AnimatePresence>
  );
}
