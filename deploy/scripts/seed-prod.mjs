#!/usr/bin/env node
// deploy/scripts/seed-prod.mjs — seed REAL idempotente (admin + catálogo mínimo).
//
// Mesma ordem e mesmos upserts do antigo seed em psql, agora via Prisma/SQLite:
//   1. AuthUserIdentity: admin (ACTIVE, e-mail verificado).
//   2. AuthCredential: senha do admin (scrypt PHC, mesmo formato de
//      apps/api/src/modules/auth/crypto.ts).
//   3. AccessAccessGrant: role ADMIN global p/ o admin.
//   4. CustomersCustomerProfile: perfil PF do admin.
//   5. Catálogo mínimo (products + features + plans + plan_features).
//
// TROCA DE SENHA OBRIGATÓRIA: o schema não tem mustChangePassword; a obrigação é
// PROCEDURAL (docs/RUNBOOKS/deploy.md exige a troca no 1º login).
//
// Env: DATABASE_URL_SQLITE (default file:./aurumbit.db), SEED_ADMIN_EMAIL
// (default admin@aurumbit.local), SEED_ADMIN_PASSWORD (OBRIGATÓRIA; nunca logada).
// Saída: 0 = ok; 1 = falha. Nunca imprime senha/hash.
import { randomBytes, scryptSync } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const log = (m) => console.log(`[seed-prod] ${m}`);

function makeHash(pw) {
  // $scrypt$N$r$p$saltB64$hashB64 (N=16384 r=8 p=1 keylen=32) — igual ao crypto.ts.
  const salt = randomBytes(16);
  const dk = scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
  return `$scrypt$16384$8$1$${salt.toString('base64')}$${dk.toString('base64')}`;
}

async function main() {
  const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@aurumbit.local';
  const adminNorm = adminEmail.trim().toLowerCase().replace(/\s+/g, '');
  const password = process.env.SEED_ADMIN_PASSWORD ?? '';
  if (password.length < 8) {
    console.error('[seed-prod] FATAL: SEED_ADMIN_PASSWORD (>=8 chars) é obrigatória');
    process.exit(1);
  }

  log(`start admin=${adminEmail} db=${process.env.DATABASE_URL_SQLITE ?? '(env/.env)'}`);

  // 1. Identidade admin.
  const identity = await prisma.authUserIdentity.upsert({
    where: { email_norm: adminNorm },
    create: {
      email_norm: adminNorm,
      email_display: adminEmail,
      status: 'ACTIVE',
      email_verified_at: new Date(),
    },
    update: {
      email_display: adminEmail,
      status: 'ACTIVE',
    },
    select: { id: true },
  });
  log(`identidade admin ok (id=${identity.id.slice(0, 8)}…)`);

  // 2. Credencial (re-run reseta a senha p/ SEED_ADMIN_PASSWORD — documentado).
  await prisma.authCredential.upsert({
    where: { identity_id: identity.id },
    create: { identity_id: identity.id, password_hash: makeHash(password) },
    update: { password_hash: makeHash(password) },
  });
  log('credencial admin ok');

  // 3. Grant ADMIN global.
  await prisma.accessAccessGrant.upsert({
    where: { subjectId_orgId_role: { subjectId: identity.id, orgId: 'global', role: 'ADMIN' } },
    create: { subjectId: identity.id, orgId: 'global', role: 'ADMIN', reason: 'seed-prod initial admin' },
    update: {},
  });
  log('grant ADMIN ok');

  // 4. Perfil PF do admin.
  await prisma.customersCustomerProfile.upsert({
    where: { identityId: identity.id },
    create: {
      kind: 'PF',
      identityId: identity.id,
      status: 'ACTIVE',
      name: 'Administrador',
      email: adminEmail,
    },
    update: { status: 'ACTIVE' },
  });
  log('perfil PF ok');

  // 5. Catálogo mínimo (upserts por chave natural; preço em centavos).
  const products = [
    ['aurum-base', 'Aurum Base', 'aurum-base', 'O essencial para quem tem 1 computador.', 1],
    ['aurum-pro', 'Aurum Pro', 'aurum-pro', 'O completo para até 3 computadores.', 3],
    ['aurum-enterprise', 'Aurum Enterprise', 'aurum-enterprise', 'Para operações grandes, com controle e gerente dedicado.', 50],
  ];
  for (const [code, name, slug, description, machinesAllowed] of products) {
    await prisma.productsProduct.upsert({
      where: { code },
      create: { code, name, slug, description, status: 'ACTIVE', machinesAllowed },
      update: { name, description, status: 'ACTIVE', machinesAllowed },
    });
  }

  const features = [
    ['OFFLINE_ACCESS', 'Funciona offline', 'Opera sem internet; só valida a licença.', 'BOOLEAN', null, 'BOTH'],
    ['SEATS', 'Computadores por chave', 'Máquinas simultâneas por licença.', 'QUOTA', 'seats', 'BOTH'],
    ['PRIORITY_SUPPORT', 'Atendimento prioritário', 'Suporte em português com prioridade.', 'BOOLEAN', null, 'BOTH'],
    ['DEDICATED_MANAGER', 'Gerente dedicado', 'Acompanhamento dedicado (Enterprise).', 'BOOLEAN', null, 'BOTH'],
    ['WEB_ACCESS', 'Acesso web', 'Terminal web da assinatura (SaaS).', 'BOOLEAN', null, 'WEB'],
    ['DESKTOP_APP', 'App desktop', 'Programa instalado, licença perpétua.', 'BOOLEAN', null, 'DESKTOP'],
  ];
  for (const [code, name, description, kind, unit, channel] of features) {
    await prisma.productsFeature.upsert({
      where: { code },
      create: { code, name, description, kind, unit, channel },
      update: { channel },
    });
  }
  log('produtos + features ok');

  const validFrom = new Date('2026-09-01T12:00:00Z');
  const plans = [
    ['aurum-base', 'AURUM_BASE_YEAR', 'Aurum Base Anual', 119900, 'YEAR'],
    ['aurum-base', 'AURUM_BASE_ONETIME', 'Aurum Base Vitalício', 349900, 'ONE_TIME'],
    ['aurum-pro', 'AURUM_PRO_MONTH', 'Aurum Pro Mensal', 14990, 'MONTH'],
    ['aurum-pro', 'AURUM_PRO_YEAR', 'Aurum Pro Anual', 119900, 'YEAR'],
    ['aurum-enterprise', 'AURUM_ENT_YEAR', 'Aurum Enterprise Anual', 499900, 'YEAR'],
  ];
  for (const [productCode, code, name, priceCents, billingInterval] of plans) {
    const product = await prisma.productsProduct.findUniqueOrThrow({ where: { code: productCode }, select: { id: true } });
    await prisma.productsProductPlan.upsert({
      where: { code_validFrom: { code, validFrom } },
      create: { productId: product.id, code, name, priceCents, billingInterval, validFrom, status: 'ACTIVE' },
      update: { status: 'ACTIVE' },
    });
  }

  const links = [
    ['AURUM_BASE_YEAR', 'OFFLINE_ACCESS', 'true'], ['AURUM_BASE_YEAR', 'SEATS', '1'], ['AURUM_BASE_YEAR', 'WEB_ACCESS', 'true'],
    ['AURUM_BASE_ONETIME', 'OFFLINE_ACCESS', 'true'], ['AURUM_BASE_ONETIME', 'SEATS', '1'], ['AURUM_BASE_ONETIME', 'DESKTOP_APP', 'true'],
    ['AURUM_PRO_MONTH', 'OFFLINE_ACCESS', 'true'], ['AURUM_PRO_MONTH', 'SEATS', '3'], ['AURUM_PRO_MONTH', 'PRIORITY_SUPPORT', 'true'], ['AURUM_PRO_MONTH', 'WEB_ACCESS', 'true'],
    ['AURUM_PRO_YEAR', 'OFFLINE_ACCESS', 'true'], ['AURUM_PRO_YEAR', 'SEATS', '3'], ['AURUM_PRO_YEAR', 'PRIORITY_SUPPORT', 'true'], ['AURUM_PRO_YEAR', 'WEB_ACCESS', 'true'],
    ['AURUM_ENT_YEAR', 'OFFLINE_ACCESS', 'true'], ['AURUM_ENT_YEAR', 'SEATS', '50'],
    ['AURUM_ENT_YEAR', 'PRIORITY_SUPPORT', 'true'], ['AURUM_ENT_YEAR', 'DEDICATED_MANAGER', 'true'], ['AURUM_ENT_YEAR', 'WEB_ACCESS', 'true'],
  ];
  for (const [planCode, featureCode, value] of links) {
    const [plan, feature] = await Promise.all([
      prisma.productsProductPlan.findFirstOrThrow({ where: { code: planCode, status: 'ACTIVE' }, select: { id: true } }),
      prisma.productsFeature.findUniqueOrThrow({ where: { code: featureCode }, select: { id: true } }),
    ]);
    await prisma.productsPlanFeature.upsert({
      where: { planId_featureId: { planId: plan.id, featureId: feature.id } },
      create: { planId: plan.id, featureId: feature.id, value },
      update: {},
    });
  }
  log('planos + vínculos ok');

  // 6. Contagens âncora (evidência do aceite).
  const counts = {
    'auth_user_identities': await prisma.authUserIdentity.count(),
    'access_access_grants': await prisma.accessAccessGrant.count(),
    'customers_customer_profiles': await prisma.customersCustomerProfile.count(),
    'products_products': await prisma.productsProduct.count(),
    'products_product_plans_active': await prisma.productsProductPlan.count({ where: { status: 'ACTIVE' } }),
    'licensing_licenses': await prisma.licensingLicense.count(),
    'billing_invoices': await prisma.billingInvoice.count(),
    'audit_audit_events': await prisma.auditAuditEvent.count(),
  };
  log(`contagens: ${JSON.stringify(counts)}`);
  log('done (admin + catálogo, idempotente).');
  log(`OBRIGATÓRIO: trocar a senha do admin (${adminEmail}) no 1º login.`);
}

main()
  .catch((e) => {
    console.error('[seed-prod] FATAL:', e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
