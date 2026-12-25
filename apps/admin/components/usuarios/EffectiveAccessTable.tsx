"use client";

import { Badge } from "@/components/ui/Badge";
import { Table, Td, Th } from "@/components/ui/table";
import { useMe } from "@/lib/auth/permissions";

/**
 * Acesso efetivo do OPERADOR logado (fonte: `/api/auth/me` → permissões de
 * staff espelhadas do backend). `finance.read` só aparece por concessão
 * explícita (PROJECT §3). A tabela lista apenas a identidade real — nada de
 * usuários fictícios.
 */
export function EffectiveAccessTable() {
  const { me, loading, error } = useMe();

  if (loading && !me) {
    return <p className="text-callout text-text2">Carregando acesso efetivo…</p>;
  }
  if (error || !me) {
    return (
      <p className="text-callout text-danger" role="alert">
        {error ?? "Não foi possível carregar a identidade."}
      </p>
    );
  }

  return (
    <Table
      caption="Acesso efetivo do operador"
      head={
        <>
          <Th>Usuário</Th>
          <Th>Papel</Th>
          <Th>Permissões efetivas</Th>
        </>
      }
    >
      <tr>
        <Td>
          {me.name}
          <span className="block text-callout text-text2">{me.email}</span>
        </Td>
        <Td>
          <Badge tone="neutral">STAFF</Badge>
        </Td>
        <Td>
          {me.permissions.length === 0 ? (
            <span className="text-callout text-text2">nenhuma</span>
          ) : (
            <span className="inline-flex flex-wrap gap-1">
              {me.permissions.map((p) => (
                <Badge key={p} tone="neutral">
                  <span className="font-mono tnum text-[0.85em]">{p}</span>
                </Badge>
              ))}
            </span>
          )}
        </Td>
      </tr>
    </Table>
  );
}
