import { randomBytes } from 'node:crypto';
import { createTestDb } from '../../common/testing/sqlite-test-db';
import { CommunicationsController } from './communications.controller';
import { EmailService, redactEmailVars } from './email.service';
import {
  parseResendWebhook,
  resolveDeliveryStatus,
  signResendWebhookPayload,
  verifyResendWebhookSignature,
} from './resend-webhook';

jest.setTimeout(30_000);

describe('resend-webhook (assinatura + parse + transições)', () => {
  const secret = `whsec_${randomBytes(32).toString('base64')}`;

  it('assinatura Svix: round-trip válido; adulterado/expirado/ausente → false', () => {
    const id = 'msg_1';
    const ts = String(Math.floor(Date.now() / 1000));
    const payload = JSON.stringify({ type: 'email.bounced' });
    const sig = signResendWebhookPayload(secret, id, ts, payload);
    const headers = { 'svix-id': id, 'svix-signature': sig, 'svix-timestamp': ts };
    expect(verifyResendWebhookSignature({ secret, payload, headers })).toBe(true);
    expect(verifyResendWebhookSignature({ secret, payload: `${payload} `, headers })).toBe(false);
    const oldTs = String(Math.floor(Date.now() / 1000) - 3600);
    const oldSig = signResendWebhookPayload(secret, id, oldTs, payload);
    expect(
      verifyResendWebhookSignature({ secret, payload, headers: { ...headers, 'svix-timestamp': oldTs, 'svix-signature': oldSig } }),
    ).toBe(false);
    expect(verifyResendWebhookSignature({ secret, payload, headers: {} })).toBe(false);
  });

  it('parse: bounced/complained/delivered mapeiam; opened só dá ack', () => {
    const b = parseResendWebhook({ id: 'w1', type: 'email.bounced', data: { email_id: 're_1' } });
    expect(b.ok).toBe(true);
    if (b.ok) {
      expect(b.event.delivery).toBe('BOUNCED');
      expect(b.event.emailId).toBe('re_1');
    }
    const c = parseResendWebhook({ id: 'w2', type: 'email.complained', data: { email_id: 're_1' } });
    expect(c.ok).toBe(true);
    if (c.ok) expect(c.event.delivery).toBe('COMPLAINED');
    const d = parseResendWebhook({ id: 'w3', type: 'email.delivered', data: { email_id: 're_1' } });
    expect(d.ok).toBe(true);
    if (d.ok) expect(d.event.delivery).toBe('DELIVERED');
    expect(resolveDeliveryStatus('email.opened')).toBeNull();
    const bad = parseResendWebhook({ type: 'email.bounced', data: {} });
    expect(bad.ok).toBe(false);
  });

  it('redactEmailVars redige segredos antes de persistir', () => {
    expect(redactEmailVars({ code: '482916', token: 'abc', actionUrl: 'https://x', expiresInMinutes: 10 })).toEqual({
      code: '[REDACTED]',
      token: '[REDACTED]',
      actionUrl: 'https://x',
      expiresInMinutes: 10,
    });
  });

  it('requestEmail: insert → true; conflito → false com status existente (sem reenvio)', async () => {
    const db = await createTestDb();
    try {
      const svc = new EmailService(db.prisma);
      const input = {
        eventId: 'evt-abc-123',
        to: 'User@Example.com',
        template: 'verify-email',
        vars: { actionUrl: 'https://x', expiresInMinutes: 30 },
      } as const;
      const first = await svc.requestEmail(input);
      expect(first).toEqual({ inserted: true, status: 'QUEUED' });

      const saved = await db.prisma.communicationsEmailMessage.findUnique({
        where: { eventId: input.eventId },
      });
      expect(saved).not.toBeNull();
      // cru nunca persiste: só hash + máscara
      expect(JSON.stringify(saved)).not.toContain('User@Example.com');

      expect(await svc.requestEmail(input)).toEqual({ inserted: false, status: 'QUEUED' });
    } finally {
      await db.cleanup();
    }
  });

  it('applyResendStatus nunca regride terminal (SENT não sobrescreve BOUNCED)', async () => {
    const db = await createTestDb();
    try {
      const svc = new EmailService(db.prisma);
      const base = {
        eventId: 'evt-1',
        recipientHash: 'h',
        recipientMasked: 'd***@example.com',
        template: 'verify-email',
      } as const;
      await db.prisma.communicationsEmailMessage.create({
        data: { ...base, resendId: 're_123', status: 'BOUNCED' },
      });

      expect(await svc.applyResendStatus('re_123', 'SENT')).toEqual({
        found: true,
        updated: false,
        previous: 'BOUNCED',
      });

      await db.prisma.communicationsEmailMessage.update({
        where: { resendId: 're_123' },
        data: { status: 'SENT' },
      });
      expect(await svc.applyResendStatus('re_123', 'BOUNCED')).toEqual({
        found: true,
        updated: true,
        previous: 'SENT',
      });
      const after = await db.prisma.communicationsEmailMessage.findUnique({ where: { resendId: 're_123' } });
      expect(after?.status).toBe('BOUNCED');

      expect(await svc.applyResendStatus('re_zzz', 'BOUNCED')).toEqual({ found: false, updated: false });
    } finally {
      await db.cleanup();
    }
  });
});

describe('CommunicationsController POST /webhooks/resend', () => {
  const body = { id: 'w-hook-1', type: 'email.bounced', data: { email_id: 're_123' } };

  function controllerWith(stubs: Partial<EmailService>) {
    const svc = { recordWebhookReceipt: jest.fn(), applyResendStatus: jest.fn(), ...stubs };
    return { controller: new CommunicationsController(svc as unknown as EmailService), svc };
  }

  it('aplica BOUNCED e retorna 200; replay do webhook → duplicate', async () => {
    const { controller, svc } = controllerWith({
      recordWebhookReceipt: jest.fn().mockResolvedValue({ inserted: true }),
      applyResendStatus: jest.fn().mockResolvedValue({ found: true, updated: true, previous: 'SENT' }),
    });
    delete process.env.RESEND_WEBHOOK_SECRET;
    const req = { headers: {} } as unknown as import('express').Request;
    const res = await controller.handleResendWebhook(req, body);
    expect(res).toMatchObject({ ok: true, status: 'BOUNCED', updated: true });
    expect(svc.applyResendStatus).toHaveBeenCalledWith('re_123', 'BOUNCED');

    const dup = controllerWith({
      recordWebhookReceipt: jest.fn().mockResolvedValue({ inserted: false }),
      applyResendStatus: jest.fn(),
    });
    const res2 = await dup.controller.handleResendWebhook(req, body);
    expect(res2).toEqual({ ok: true, duplicate: true, type: 'email.bounced' });
    expect(dup.svc.applyResendStatus).not.toHaveBeenCalled();
  });

  it('tipo sem efeito (opened) → 200 ignored sem tocar no DB', async () => {
    const { controller, svc } = controllerWith({});
    delete process.env.RESEND_WEBHOOK_SECRET;
    const req = { headers: {} } as unknown as import('express').Request;
    const res = await controller.handleResendWebhook(req, { id: 'w2', type: 'email.opened', data: {} });
    expect(res).toEqual({ ok: true, ignored: true, type: 'email.opened' });
    expect(svc.recordWebhookReceipt).not.toHaveBeenCalled();
  });

  it('com segredo configurado, assinatura inválida → 401', async () => {
    process.env.RESEND_WEBHOOK_SECRET = `whsec_${randomBytes(32).toString('base64')}`;
    const { controller } = controllerWith({});
    const req = { headers: {} } as unknown as import('express').Request;
    await expect(controller.handleResendWebhook(req, body)).rejects.toMatchObject({ status: 401 });
    delete process.env.RESEND_WEBHOOK_SECRET;
  });

  it('com segredo configurado e assinatura válida (rawBody) → 200 applied', async () => {
    const secret = `whsec_${randomBytes(32).toString('base64')}`;
    process.env.RESEND_WEBHOOK_SECRET = secret;
    const raw = JSON.stringify(body);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = signResendWebhookPayload(secret, 'msg_9', ts, raw);
    const { controller } = controllerWith({
      recordWebhookReceipt: jest.fn().mockResolvedValue({ inserted: true }),
      applyResendStatus: jest.fn().mockResolvedValue({ found: true, updated: true, previous: 'SENT' }),
    });
    const req = {
      headers: { 'svix-id': 'msg_9', 'svix-signature': sig, 'svix-timestamp': ts },
      rawBody: raw,
    } as unknown as import('express').Request;
    const res = await controller.handleResendWebhook(req, JSON.parse(raw));
    expect(res).toMatchObject({ ok: true, status: 'BOUNCED' });
    delete process.env.RESEND_WEBHOOK_SECRET;
  });
});
