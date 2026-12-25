"use client";

import { useEffect, useState } from "react";
import { KpiCard } from "@/components/dashboard/KpiCard";
import { ErrorState } from "@/components/feedback/ErrorState";
import { apiGet } from "@/lib/api/client";
import { fetchStageCounts } from "@/lib/customers";
import type { CustomerSummaryCounts } from "@/lib/customers";
import type { Page, ProductView } from "@/lib/types";

/**
 * Painel operacional.
 *
 * Todos os números vêm dos BFFs reais (`/api/customers/summary` e
 * `/api/products`). Sem dado = sem card (nunca um número inventado): com o
 * sistema zerado, tudo aparece em zero.
 */
export default function DashboardPage() {
  const [counts, setCounts] = useState<CustomerSummaryCounts | null>(null);
  const [productCount, setProductCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    void Promise.allSettled([
      fetchStageCounts(),
      apiGet<Page<ProductView>>("/api/products"),
    ]).then(([c, p]) => {
      if (cancelled) return;
      if (c.status === "fulfilled") setCounts(c.value);
      else setError("Falha ao carregar o funil de clientes.");
      if (p.status === "fulfilled") setProductCount(p.value.data.length);
      else setError((prev) => prev ?? "Falha ao carregar o catálogo de produtos.");
    });
    return () => {
      cancelled = true;
    };
  }, [nonce]);

  const loading = !counts && !error && productCount === null;

  return (
    <div>
      <div className="mb-4">
        <h1 className="m-0 text-title-page text-text1">Painel</h1>
        <p className="m-0 mt-1 text-callout text-text2">
          Indicadores reais do ambiente. Sem dado no backend, não há número.
        </p>
      </div>

      {error && (
        <div className="mb-4">
          <ErrorState message={error} onRetry={() => setNonce((n) => n + 1)} />
        </div>
      )}

      {loading ? (
        <p className="text-callout text-text2" aria-busy="true">
          Carregando indicadores…
        </p>
      ) : (
        <div
          style={{
            display: "grid",
            gap: "1rem",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          }}
        >
          {counts && (
            <>
              <KpiCard label="Clientes ativos" value={counts.ACTIVE} />
              <KpiCard label="Prospects" value={counts.PROSPECT} />
              <KpiCard label="Aguardando pagamento" value={counts.PENDING_PAYMENT} />
              <KpiCard label="Suspensos" value={counts.SUSPENDED} />
              <KpiCard label="Cancelados" value={counts.CANCELLED} />
            </>
          )}
          {productCount !== null && (
            <KpiCard label="Produtos no catálogo" value={productCount} />
          )}
        </div>
      )}
    </div>
  );
}
