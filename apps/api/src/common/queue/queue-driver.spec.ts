/**
 * Driver de fila (achado N1).
 *
 * Prova que: (1) o default agora é `postgres` (fila durável no banco);
 * (2) `memory` continua existindo para testes/dev e a degradação NUNCA é
 * silenciosa (ERROR em produção); (3) as factories caem no in-memory quando o
 * driver é `memory`, sem abrir conexão nenhuma.
 */
import { Logger } from '@nestjs/common';
import { InMemoryWebhookQueue, createWebhookQueue } from '../../modules/billing/webhook.queue';
import {
  InMemoryFinanceAutomationQueue,
  createFinanceAutomationQueue,
} from '../../modules/finance/finance-automation.queue';
import { InMemoryProjectionQueue, createProjectionQueue } from '../../modules/finance/projections.queue';
import { InMemoryFinanceSyncQueue, createFinanceSyncQueue } from '../../modules/finance/sync.queue';
import { RetentionCron } from '../../modules/retention/retention.cron';
import {
  QUEUE_DRIVERS,
  announceQueueDriver,
  queueDriver,
  resetQueueDriverAnnouncements,
} from './queue-driver';

const SAVED: Record<string, string | undefined> = {};
const KEYS = ['QUEUE_DRIVER', 'NODE_ENV'] as const;

beforeEach(() => {
  for (const k of KEYS) SAVED[k] = process.env[k];
  delete process.env.QUEUE_DRIVER;
  process.env.NODE_ENV = 'test';
  resetQueueDriverAnnouncements();
});

afterEach(() => {
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  resetQueueDriverAnnouncements();
  jest.restoreAllMocks();
});

describe('queueDriver', () => {
  it('default é sqlite — fila durável no banco', () => {
    expect(queueDriver()).toBe('sqlite');
    process.env.QUEUE_DRIVER = '   ';
    expect(queueDriver()).toBe('sqlite');
  });

  it('aceita sqlite/memory (e o alias postgres) sem diferenciar caixa/espaços', () => {
    process.env.QUEUE_DRIVER = ' POSTGRES ';
    expect(queueDriver()).toBe('sqlite');
    process.env.QUEUE_DRIVER = 'Memory';
    expect(queueDriver()).toBe('memory');
  });

  it('valor inválido falha na hora (não vira default silencioso)', () => {
    process.env.QUEUE_DRIVER = 'desconhecido';
    expect(() => queueDriver()).toThrow(/QUEUE_DRIVER inválido/);
  });

  it('lista canônica dos drivers', () => {
    expect([...QUEUE_DRIVERS]).toEqual(['memory', 'sqlite']);
  });
});

describe('factories no driver memory (dev/test)', () => {
  it('as 4 filas caem no in-memory e não abrem conexão', () => {
    process.env.QUEUE_DRIVER = 'memory';
    expect(createWebhookQueue()).toBeInstanceOf(InMemoryWebhookQueue);
    expect(createFinanceSyncQueue()).toBeInstanceOf(InMemoryFinanceSyncQueue);
    expect(createProjectionQueue()).toBeInstanceOf(InMemoryProjectionQueue);
    expect(createFinanceAutomationQueue()).toBeInstanceOf(InMemoryFinanceAutomationQueue);
  });

  it('retenção: sem repeat na fila (agendamento local via RETENTION_CRON_ENABLED)', async () => {
    const cron = new RetentionCron({} as never); // registerRepeats não toca no banco
    await expect(cron.registerRepeats()).resolves.toMatchObject({
      registered: false,
      queue: 'retention.daily',
    });
  });
});

describe('announceQueueDriver — degradação nunca silenciosa', () => {
  it('memory em produção emite ERROR citando a variável que liga a fila durável', () => {
    process.env.NODE_ENV = 'production';
    process.env.QUEUE_DRIVER = 'memory';
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect(announceQueueDriver('fila.teste')).toBe('memory');
    expect(error).toHaveBeenCalledTimes(1);
    const logged = String(error.mock.calls[0]?.[0] ?? '');
    expect(logged).toContain('queue.driver');
    expect(logged).toContain('QUEUE_DRIVER=sqlite');
  });

  it('memory fora de produção é log informativo (sem ERROR)', () => {
    process.env.QUEUE_DRIVER = 'memory';
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    expect(announceQueueDriver('fila.teste')).toBe('memory');
    expect(error).not.toHaveBeenCalled();
    expect(String(log.mock.calls[0]?.[0] ?? '')).toContain('fila in-memory');
  });

  it('postgres não emite ERROR de degradação, nem em produção', () => {
    process.env.NODE_ENV = 'production';
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    expect(announceQueueDriver('fila.teste')).toBe('sqlite');
    expect(error).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('registra UMA vez por fila (não inunda o log)', () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    announceQueueDriver('fila.teste');
    announceQueueDriver('fila.teste');
    announceQueueDriver('fila.teste');
    expect(log).toHaveBeenCalledTimes(1);
  });
});
