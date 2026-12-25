"use client";

import { Building2 } from "lucide-react";
import { useMe } from "@/lib/auth/permissions";

/**
 * Identidade de escopo do operador no topo do app.
 *
 * Staff administrativo é GLOBAL (`organizationId` vazio) — não existe
 * organização fictícia. Quando o RBAC de staff passar a escopar por
 * organização, o seletor real entra aqui (lista vinda do backend).
 */
export function OrgSwitcher() {
  const { me } = useMe();
  const label = me?.organizationId ? me.organizationId : "Acesso global";

  return (
    <div
      className="flex h-11 shrink-0 items-center gap-2 rounded-base border border-line2 bg-bg2 px-3 text-callout text-text1"
      title={me?.organizationId ? `Organização ativa: ${me.organizationId}` : "Operador administrativo sem organização de cliente"}
    >
      <Building2 size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-text2" />
      <span className="max-w-40 truncate">{label}</span>
    </div>
  );
}
