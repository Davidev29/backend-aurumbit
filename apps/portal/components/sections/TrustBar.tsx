"use client";

import {
  BadgeCheck,
  WifiOff,
  LifeBuoy,
  ShieldCheck,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export interface TrustBarItem {
  icon: LucideIcon;
  label: string;
}

interface TrustBarProps {
  items?: TrustBarItem[];
}

/** Faixa de confiança: o que realmente entregamos, em texto direto. */
const DEFAULT_ITEMS: TrustBarItem[] = [
  { icon: WifiOff, label: "Funciona até 7 dias sem internet (Base/Pro)" },
  { icon: WifiOff, label: "Funciona até 30 dias sem internet (Enterprise)" },
  { icon: BadgeCheck, label: "1, 3 ou 50+ computadores por chave" },
  { icon: BadgeCheck, label: "Pagamento: Pix, boleto ou cartão" },
  { icon: BadgeCheck, label: "Chave liberada após a confirmação do pagamento" },
  { icon: ShieldCheck, label: "Dados tratados com cuidado (LGPD)" },
  { icon: LifeBuoy, label: "Atendimento em português" },
  { icon: BadgeCheck, label: "Preço claro, sem taxa escondida" },
];

/** Quantas vezes cada metade repete a lista — garante largura > 200% do viewport. */
const REPEAT_PER_HALF = 3;

function MarqueeHalf({ items, hidden }: { items: TrustBarItem[]; hidden?: boolean }) {
  const loop = Array.from({ length: REPEAT_PER_HALF }, () => items).flat();
  return (
    <div className="flex shrink-0 items-center" aria-hidden={hidden ? "true" : undefined}>
      {loop.map(({ icon: Icon, label }, i) => (
        <span key={`${label}-${i}`}
          className="mx-7 flex items-center gap-2.5 whitespace-nowrap"
        >
          <Icon className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" strokeWidth={1.75} />
          <span className="text-caption font-medium text-text2">{label}</span>
          <span
            className="ml-7 inline-block h-1.5 w-1.5 shrink-0 rotate-45 bg-accent/40"
            aria-hidden="true"
          />
        </span>
      ))}
    </div>
  );
}

/**
 * Faixa de confiança no rodapé do hero.
 * Marquee infinito real: 2 metades idênticas (cada uma com 3x a lista),
 * animação de -50% em loop linear — nunca há fim nem salto.
 * Pausa no hover/focus, respeita prefers-reduced-motion e forced-colors.
 */
export function TrustBar({ items = DEFAULT_ITEMS }: TrustBarProps) {
  return (
    <div className="relative border-t border-line2 backdrop-blur-md" style={{ background: "color-mix(in srgb, var(--bg-1) 85%, transparent)" }}>
      <style>{`
        @keyframes hero-marquee {
          from { transform: translate3d(0, 0, 0); }
          to { transform: translate3d(-50%, 0, 0); }
        }
        .hero-marquee-viewport {
          mask-image: linear-gradient(to right, transparent, #000 8%, #000 92%, transparent);
          -webkit-mask-image: linear-gradient(to right, transparent, #000 8%, #000 92%, transparent);
        }
        .hero-marquee-track {
          animation: hero-marquee 60s linear infinite;
          will-change: transform;
          backface-visibility: hidden;
        }
        .hero-marquee:hover .hero-marquee-track,
        .hero-marquee:focus-within .hero-marquee-track,
        .hero-marquee:active .hero-marquee-track {
          animation-play-state: paused;
        }
        @media (prefers-reduced-motion: reduce) {
          .hero-marquee-track { animation: none !important; }
        }
        @media (forced-colors: active) {
          .hero-marquee-viewport { mask-image: none; -webkit-mask-image: none; }
        }
      `}</style>
      <div className="container-portal px-4 pb-1 pt-5 text-center">
        <p className="text-micro font-semibold uppercase tracking-wider text-accent">
          Sistemas modernos para operação real
        </p>
        <p className="mt-1 text-caption text-text2">
          Do sistema ao agente IA — preço fechado antes de começar, sem taxa escondida.
        </p>
      </div>
      <div className="hero-marquee relative overflow-hidden py-3.5">
        <div
          className="hero-marquee-viewport overflow-hidden"
        >
          <div className="hero-marquee-track flex w-max">
            <MarqueeHalf items={items} />
            <MarqueeHalf items={items} hidden />
          </div>
        </div>
      </div>
    </div>
  );
}
