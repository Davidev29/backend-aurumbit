import type { MeResponse } from "../types";

/**
 * Regras de STAFF do terminal administrativo.
 *
 * O backend decide de verdade (`StaffGuard`): role `STAFF_*` no JWT ou e-mail na
 * allowlist `ADMIN_STAFF_EMAILS`. Aqui espelhamos a MESMA allowlist (env) apenas
 * para a UI (menu/guards de tela). Isto NUNCA é autorização: o Nest responde 403
 * de qualquer forma.
 */
export function isStaffEmail(email: string | null | undefined): boolean {
  const allow = (process.env.ADMIN_STAFF_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const normalized = (email ?? "").trim().toLowerCase();
  return normalized.length > 0 && allow.includes(normalized);
}

/**
 * Permissões exibidas no terminal administrativo para staff.
 * Espelho de UI do papel administrativo — o backend continua decidindo cada
 * escrita (guards por rota + `x-role`/staff).
 */
export const STAFF_PERMISSIONS = [
  "customer.read",
  "user.read",
  "license.read",
  "license.adjust",
  "bonus.grant",
  "finance.read",
  "finance.manage",
  "billing.read",
  "billing.manage",
  "product.manage",
  "support.manage",
] as const;

/** Nome de exibição derivado do e-mail (sem inventar cadastro que não existe). */
export function displayNameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? email;
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** `MeResponse` de staff a partir da identidade REAL do backend. */
export function staffMe(input: {
  id: string;
  email: string;
  mfaEnabled: boolean;
}): MeResponse {
  return {
    id: input.id,
    email: input.email,
    name: displayNameFromEmail(input.email),
    mfaRequired: false,
    mfaVerified: input.mfaEnabled,
    // Staff administrativo é GLOBAL (sem organização de cliente).
    organizationId: "",
    permissions: [...STAFF_PERMISSIONS],
  };
}
