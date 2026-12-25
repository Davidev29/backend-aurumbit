/**
 * Ponte de RBAC de STAFF (mesma convenção do `StaffGuard`).
 *
 * O login do domínio `auth` emite `roles: []`; rotas administrativas usam
 * `@Roles('billing.manage')`, `@Roles('STAFF_ADMIN')` etc. Sem papéis no JWT,
 * nenhuma delas abre nem para o operador declarado em `ADMIN_STAFF_EMAILS`.
 * Aqui a allowlist vira papel SOMENTE para e-mails declarados explicitamente:
 * nunca por omissão (sem a env, ninguém ganha nada).
 */

/** Papel super-admin do terminal (satisfaz `@Roles('STAFF_ADMIN')`). */
export const STAFF_ADMIN_ROLE = 'STAFF_ADMIN';

/**
 * Permissões consumidas pelas telas administrativas (espelho do
 * `apps/admin/lib/auth/staff.ts`). Cobrem os `@Roles('<permissão>')` da API.
 */
export const STAFF_PERMISSIONS = [
  'customer.read',
  'user.read',
  'license.read',
  'license.adjust',
  'bonus.grant',
  'finance.read',
  'finance.manage',
  'billing.read',
  'billing.manage',
  'product.manage',
  'support.manage',
] as const;

/** Allowlist de e-mails de staff (`ADMIN_STAFF_EMAILS=a@b.com,c@d.com`). */
export function allowedStaffEmails(): Set<string> {
  return new Set(
    (process.env.ADMIN_STAFF_EMAILS ?? '')
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Roles a gravar no JWT de acesso. Vazio para cliente comum; completo para
 * e-mail na allowlist. Case/espacos normalizados.
 */
export function staffRolesForEmail(email: string | null | undefined): string[] {
  const norm = (email ?? '').trim().toLowerCase();
  if (!norm || !allowedStaffEmails().has(norm)) return [];
  return [STAFF_ADMIN_ROLE, ...STAFF_PERMISSIONS];
}
