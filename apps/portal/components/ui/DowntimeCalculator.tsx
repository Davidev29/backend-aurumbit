"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Calculadora "custo de parada": estima a perda por hora de operação parada.
 * Valores ilustrativos — o usuário ajusta à realidade da empresa.
 */
export function DowntimeCalculator() {
  const [faturamentoDia, setFaturamentoDia] = useState(3000);
  const [horasParado, setHorasParado] = useState(4);
  const [diasMes, setDiasMes] = useState(22);

  const faturamentoHora = faturamentoDia / 8;
  const perdaHora = faturamentoHora * horasParado;
  const perdaMes = perdaHora * (diasMes / 30) * 4; // ~4 incidentes/mês ilustrativo
  const perdaAno = perdaMes * 12;

  return (
    <div className="rounded-base border border-line2 bg-bg1/80 p-5 backdrop-blur-sm" style={{ background: "color-mix(in srgb, var(--bg-1) 85%, transparent)" }}>
      <p className="mb-3 font-mono text-caption text-accent">Calculadora de custo de parada</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="mb-1 block text-caption text-text2">Faturamento/dia (R$)</span>
          <input
            type="number"
            min={0}
            value={faturamentoDia}
            onChange={(e) => setFaturamentoDia(Number(e.target.value) || 0)}
            className="w-full rounded-base border border-line2 bg-bg1 px-3 py-2 text-body text-text1 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-caption text-text2">Horas parado por incidente</span>
          <input
            type="number"
            min={0}
            step={0.5}
            value={horasParado}
            onChange={(e) => setHorasParado(Number(e.target.value) || 0)}
            className="w-full rounded-base border border-line2 bg-bg1 px-3 py-2 text-body text-text1 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-caption text-text2">Dias de operação/mês</span>
          <input
            type="number"
            min={1}
            value={diasMes}
            onChange={(e) => setDiasMes(Number(e.target.value) || 1)}
            className="w-full rounded-base border border-line2 bg-bg1 px-3 py-2 text-body text-text1 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
          />
        </label>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-3">
        <div className="rounded-base bg-accent-soft p-3 text-center">
          <p className="text-caption text-text2">Perda por incidente</p>
          <p className="font-display text-headline font-bold text-accent">
            {perdaHora.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
          </p>
        </div>
        <div className="rounded-base bg-accent-soft p-3 text-center">
          <p className="text-caption text-text2">Perda/mês (~4 incidentes)</p>
          <p className="font-display text-headline font-bold text-accent">
            {perdaMes.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
          </p>
        </div>
        <div className="rounded-base bg-accent-soft p-3 text-center">
          <p className="text-caption text-text2">Perda/ano</p>
          <p className="font-display text-headline font-bold text-accent">
            {perdaAno.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
          </p>
        </div>
      </div>
      <p className="mt-3 text-caption text-text3">
        Estimativa ilustrativa: 8h de operação/dia e ~4 incidentes/mês. Ajuste aos seus números.
        Programas que funcionam sem internet reduzem essa perda a zero nos dias de queda.
      </p>
    </div>
  );
}
