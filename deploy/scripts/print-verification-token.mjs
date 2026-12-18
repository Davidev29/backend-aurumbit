#!/usr/bin/env node
// deploy/scripts/print-verification-token.mjs — DEV-ONLY.
//
// O e-mail de confirmação do cadastro (template `verify-email`) pode ainda não
// ter consumidor em runtime: o token opaco de uso único vive no outbox
// (`AuthOutboxEvent.payload.verificationToken`). Este helper imprime o link
// pronto para concluir o fluxo cadastro → verificação em desenvolvimento. Em
// ambiente com o pipeline de e-mails ligado, NÃO use isto.
//
// Uso: node deploy/scripts/print-verification-token.mjs
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const portalUrl = process.env.PORTAL_URL ?? 'http://localhost:3002';

function tokenOf(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const token = payload.verificationToken;
  return typeof token === 'string' && token.length > 0 ? token : null;
}

try {
  // Sempre o MAIS RECENTE (cadastro ou resend — ambos emitem o mesmo tipo).
  const rows = await prisma.authOutboxEvent.findMany({
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: { payload: true },
  });
  const token = rows.map((r) => tokenOf(r.payload)).find(Boolean);
  if (!token) {
    console.error('Nenhum token de verificação no outbox — cadastre-se pelo portal primeiro.');
    process.exitCode = 1;
  } else {
    console.log(`${portalUrl}/verificar-email?token=${token}`);
  }
} finally {
  await prisma.$disconnect();
}
