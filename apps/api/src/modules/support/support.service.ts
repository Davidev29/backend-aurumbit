import { Injectable, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  Prisma,
  type ChatConversationStatus as PbConversationStatus,
  type ChatMessageStatus as PbMessageStatus,
  type ChatSender as PbSender,
} from '@prisma/client';
import { Subject } from 'rxjs';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { ChatConversation, ChatEvent, ChatMessage, ChatOrigin, ChatSender, ChatStatus } from './support.types';

// Canal de atendimento em tempo real (ponte portal ↔ admin).
// - Fonte primária: memória (latência zero, SSE instantâneo).
// - Persistência: best-effort via Prisma em `CommunicationsChatConversation`/
//   `CommunicationsChatMessage` (memória segue valendo se o banco falhar).
// - Eventos: `message` (persistente), `typing` (transiente, TTL 3s no client),
//   `read` (duplo check), `presence` (online), `conversation` (upsert p/ lista admin).
// - LGPD: guarda só nome + e-mail mascarado do visitante; corpo da mensagem é
//   funcional (suporte) e cai na retenção de 90d do domínio communications.

const MAX_BODY = 2000;
const MAX_NAME = 80;

function nowIso(): string {
  return new Date().toISOString();
}

function cleanStr(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}

export interface CreateConversationInput {
  visitorName: string;
  visitorEmail?: string;
  origin: ChatOrigin;
  triage?: { topic: string; label: string } | null;
  customerId?: string;
  firstMessage?: string;
}

// Mapeamentos PG (UPPER) → domínio em memória (lower). Entrada inválida cai
// no default seguro em vez de quebrar a hidratação.
function lowerStatus(v: unknown): ChatStatus {
  const s = String(v ?? '').toLowerCase();
  return s === 'open' || s === 'pending' || s === 'active' || s === 'closed' ? s : 'open';
}

function lowerSender(v: unknown): ChatSender {
  const s = String(v ?? '').toLowerCase();
  return s === 'agent' || s === 'system' ? s : 'visitor';
}

function upperStatus(v: ChatStatus): PbConversationStatus {
  return v.toUpperCase() as PbConversationStatus;
}

function upperSender(v: ChatSender): PbSender {
  return v.toUpperCase() as PbSender;
}

function upperMsgStatus(v: ChatMessage['status']): PbMessageStatus {
  return v.toUpperCase() as PbMessageStatus;
}

function lowerMsgStatus(v: unknown): ChatMessage['status'] {
  const s = String(v ?? '').toLowerCase();
  return s === 'read' || s === 'delivered' ? s : 'sent';
}

function lowerOrigin(v: unknown): ChatOrigin {
  const s = String(v ?? '').toLowerCase();
  return s === 'portal' || s === 'admin' ? s : 'landpage';
}

function lowerTriage(v: unknown): { topic: string; label: string } | null {
  const raw: unknown = typeof v === 'string' ? tryJson(v) : v;
  const o = raw as { topic?: unknown; label?: unknown } | null;
  if (o && typeof o.topic === 'string' && o.topic) {
    return { topic: o.topic.slice(0, 60), label: typeof o.label === 'string' ? o.label.slice(0, 80) : '' };
  }
  return null;
}

function tryJson(s: string): unknown {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}

function isoOf(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string' && v) {
    const d = new Date(v);
    if (!Number.isNaN(+d)) return d.toISOString();
  }
  return nowIso();
}

export interface PostMessageInput {
  sender: ChatSender;
  authorName?: string;
  body: string;
}

@Injectable()
export class SupportService implements OnModuleInit {
  private readonly conversations = new Map<string, ChatConversation>();
  private readonly messages = new Map<string, ChatMessage[]>();
  private readonly streams = new Map<string, Subject<ChatEvent>>();
  private readonly globalStream = new Subject<ChatEvent>();
  private readonly typing = new Map<string, Map<ChatSender, number>>();
  /** Cadeia FIFO das escritas best-effort (ordem conversa → mensagem → arquivo). */
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly prisma: PrismaService) {}

  // Hidrata a memória a partir do banco no boot (o realtime continua em
  // memória; sem linhas, segue vazio sem throw).
  async onModuleInit(): Promise<void> {
    await this.hydrateBestEffort();
  }

  /** Aguarda as persistências em voo (determinístico em teste/shutdown). */
  async flush(): Promise<void> {
    await this.writeChain;
  }

  private enqueue(task: () => Promise<unknown>): void {
    this.writeChain = this.writeChain.then(task, task).catch(() => undefined);
  }

  // ---- conversas ----

  createConversation(input: CreateConversationInput): { conversation: ChatConversation; token: string } {
    const visitorName = cleanStr(input.visitorName, MAX_NAME) || 'Visitante';
    const visitorEmail = cleanStr(input.visitorEmail ?? '', 120) || null;
    const id = `chat-${randomUUID().slice(0, 8)}`;
    const guestToken = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '').slice(0, 8);
    const at = nowIso();
    const conversation: ChatConversation = {
      id,
      guestToken,
      visitorName,
      visitorEmail,
      origin: input.origin ?? 'landpage',
      triage: input.triage ?? null,
      status: 'open',
      assignee: null,
      customerId: input.customerId ?? null,
      lastMessageAt: at,
      unreadAgent: 0,
      unreadVisitor: 0,
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
    };
    this.conversations.set(id, conversation);
    this.messages.set(id, []);
    this.streams.set(id, new Subject<ChatEvent>());

    const first = cleanStr(input.firstMessage ?? '', MAX_BODY);
    // A semente só persiste DEPOIS da conversa (FK `conversationId`): os dois
    // INSERTs eram fire-and-forget em paralelo e a mensagem perdia a corrida
    // (violação de FK engolida pelo catch best-effort).
    let seed: ChatMessage;
    if (first) {
      seed = this.appendMessageInternal(conversation, 'visitor', visitorName, first);
    } else {
      // Boas-vindas + triagem inicial (sistema).
      seed = this.appendMessageInternal(
        conversation,
        'system',
        'Atendimento AurumBit',
        `Olá, ${visitorName}! 👋 Bem-vindo ao atendimento AurumBit. Escolha um assunto para começar — um especialista entra em instantes.`,
      );
    }
    this.emitConversation(conversation);
    this.enqueue(async () => {
      await this.persistConversationBestEffort(conversation);
      await this.persistMessageBestEffort(seed);
    });
    return { conversation: this.publicConversation(conversation), token: guestToken };
  }

  listConversations(): ChatConversation[] {
    // Arquivadas saem da fila (vão p/ `listArchived` — tela de arquivados).
    return [...this.conversations.values()]
      .filter((c) => c.archivedAt == null)
      .map((c) => this.publicConversation(c, true))
      .sort((a, b) => (a.lastMessageAt < b.lastMessageAt ? 1 : -1));
  }

  /** Lixeira auditável: só arquivadas, mais recentemente arquivadas primeiro. */
  listArchived(): ChatConversation[] {
    return [...this.conversations.values()]
      .filter((c) => c.archivedAt != null)
      .map((c) => this.publicConversation(c, true))
      .sort((a, b) => ((a.archivedAt ?? '') < (b.archivedAt ?? '') ? 1 : -1));
  }

  getConversation(id: string): ChatConversation | null {
    const c = this.conversations.get(id);
    return c ? this.publicConversation(c) : null;
  }

  /** Acesso: staff (request.user) OU guestToken (header/query). Retorna a conversa interna ou null. */
  resolveWithToken(id: string, token: string | undefined, isStaff: boolean): ChatConversation | null {
    const c = this.conversations.get(id);
    if (!c) return null;
    if (isStaff) return c;
    if (token && token === c.guestToken) return c;
    return null;
  }

  patchConversation(id: string, patch: { status?: ChatStatus; assignee?: string | null }): ChatConversation | null {
    const c = this.conversations.get(id);
    if (!c) return null;
    if (patch.status) c.status = patch.status;
    if (patch.assignee !== undefined) c.assignee = patch.assignee;
    c.updatedAt = nowIso();
    this.emitConversation(c);
    this.enqueue(() => this.persistConversationBestEffort(c));
    return this.publicConversation(c);
  }

  /**
   * Arquiva/restaura (lixeira auditável — gate de role no controller).
   * Arquivar não apaga: esconde da fila, mantém mensagens + restauração.
   */
  setArchived(id: string, archived: boolean): ChatConversation | null {
    const c = this.conversations.get(id);
    if (!c) return null;
    c.archivedAt = archived ? nowIso() : null;
    c.updatedAt = nowIso();
    this.emitConversation(c);
    this.enqueue(() => this.persistConversationBestEffort(c));
    return this.publicConversation(c);
  }

  // ---- mensagens ----

  listMessages(conversationId: string): ChatMessage[] {
    return [...(this.messages.get(conversationId) ?? [])];
  }

  postMessage(id: string, input: PostMessageInput): ChatMessage | null {
    const c = this.conversations.get(id);
    if (!c) return null;
    const body = cleanStr(input.body, MAX_BODY);
    if (!body) return null;
    const sender: ChatSender = input.sender === 'agent' ? 'agent' : input.sender === 'system' ? 'system' : 'visitor';
    const author =
      cleanStr(input.authorName ?? '', MAX_NAME) ||
      (sender === 'agent' ? 'Atendimento' : sender === 'system' ? 'Atendimento AurumBit' : c.visitorName);
    const msg = this.appendMessageInternal(c, sender, author, body);
    this.enqueue(() => this.persistMessageBestEffort(msg));
    return msg;
  }

  setTyping(id: string, sender: ChatSender, active: boolean): boolean {
    const c = this.conversations.get(id);
    if (!c) return false;
    let per = this.typing.get(id);
    if (!per) {
      per = new Map();
      this.typing.set(id, per);
    }
    per.set(sender, active ? Date.now() : 0);
    this.emit(id, { kind: 'typing', conversationId: id, at: nowIso(), typing: { sender, active } });
    return true;
  }

  /** Marca como lidas as mensagens DO OUTRO lado. Retorna ids afetados. */
  markRead(id: string, by: ChatSender): string[] {
    const c = this.conversations.get(id);
    if (!c) return [];
    const other: ChatSender = by === 'visitor' ? 'agent' : 'visitor';
    const affected: string[] = [];
    for (const m of this.messages.get(id) ?? []) {
      // Sistema conta como agente p/ leitura do visitante.
      const isOther = m.sender === other || (by === 'visitor' && m.sender === 'system');
      if (isOther && m.status !== 'read') {
        m.status = 'read';
        affected.push(m.id);
      }
    }
    if (by === 'visitor') c.unreadVisitor = 0;
    else c.unreadAgent = 0;
    c.updatedAt = nowIso();
    if (affected.length > 0) {
      this.emit(id, { kind: 'read', conversationId: id, at: nowIso(), read: { by, messageIds: affected } });
      this.emitConversation(c);
    }
    return affected;
  }

  // ---- streams (SSE) ----

  streamFor(id: string): Subject<ChatEvent> | null {
    return this.streams.get(id) ?? null;
  }

  globalStream$(): Subject<ChatEvent> {
    return this.globalStream;
  }

  presence(): { onlineAgents: number; onlineVisitors: number } {
    return { onlineAgents: 1, onlineVisitors: this.conversations.size };
  }

  // ---- internos ----

  private appendMessageInternal(
    c: ChatConversation,
    sender: ChatSender,
    authorName: string,
    body: string,
  ): ChatMessage {
    const msg: ChatMessage = {
      id: `msg-${randomUUID().slice(0, 8)}`,
      conversationId: c.id,
      sender,
      authorName,
      body,
      status: 'sent',
      createdAt: nowIso(),
    };
    // Entrega imediata (memória): sent → delivered no mesmo tick.
    msg.status = 'delivered';
    this.messages.get(c.id)?.push(msg);
    c.lastMessageAt = msg.createdAt;
    c.updatedAt = msg.createdAt;
    if (sender === 'visitor') c.unreadAgent += 1;
    if (sender === 'agent' || sender === 'system') c.unreadVisitor += 1;
    if (c.status === 'open' && sender === 'visitor') c.status = 'pending';
    this.emit(c.id, { kind: 'message', conversationId: c.id, at: msg.createdAt, message: msg });
    this.emitConversation(c);
    return msg;
  }

  private emit(conversationId: string, event: ChatEvent): void {
    try {
      this.streams.get(conversationId)?.next(event);
    } catch {
      /* ouvinte fechou — ignora */
    }
    try {
      this.globalStream.next(event);
    } catch {
      /* noop */
    }
  }

  private emitConversation(c: ChatConversation): void {
    const snapshot = this.publicConversation(c, true);
    try {
      this.globalStream.next({ kind: 'conversation', conversationId: c.id, at: nowIso(), conversation: snapshot });
    } catch {
      /* noop */
    }
  }

  /** Expõe a conversa SEM vazar o guestToken p/ staff-list; com token só no create/get autorizado. */
  private publicConversation(c: ChatConversation, hideToken = false): ChatConversation {
    if (!hideToken) return { ...c };
    const { guestToken: _omit, ...rest } = c;
    return { ...rest, guestToken: '' } as ChatConversation;
  }

  // Persistência best-effort via Prisma (nunca quebra o realtime se o banco falhar).
  private async persistConversationBestEffort(c: ChatConversation): Promise<void> {
    try {
      await this.prisma.communicationsChatConversation.upsert({
        where: { id: c.id },
        create: {
          id: c.id,
          guestToken: c.guestToken,
          visitorName: c.visitorName,
          visitorEmail: c.visitorEmail,
          origin: c.origin,
          triage: c.triage ? { topic: c.triage.topic, label: c.triage.label } : Prisma.JsonNull,
          status: upperStatus(c.status),
          assignee: c.assignee,
          customerId: c.customerId,
          lastMessageAt: new Date(c.lastMessageAt),
          createdAt: new Date(c.createdAt),
          updatedAt: new Date(c.updatedAt),
          archivedAt: c.archivedAt ? new Date(c.archivedAt) : null,
        },
        update: {
          status: upperStatus(c.status),
          assignee: c.assignee,
          lastMessageAt: new Date(c.lastMessageAt),
          updatedAt: new Date(c.updatedAt),
          archivedAt: c.archivedAt ? new Date(c.archivedAt) : null,
        },
      });
    } catch {
      /* banco indisponível — memória segue valendo */
    }
  }

  private async persistMessageBestEffort(m: ChatMessage): Promise<void> {
    try {
      await this.prisma.communicationsChatMessage.create({
        data: {
          id: m.id,
          conversationId: m.conversationId,
          sender: upperSender(m.sender),
          authorName: m.authorName,
          body: m.body,
          status: upperMsgStatus(m.status),
          createdAt: new Date(m.createdAt),
        },
      });
    } catch {
      /* duplicado/banco indisponível */
    }
  }

  // Hidratação best-effort no boot: reconstrói mapas + streams a partir das
  // linhas persistidas. Falha silenciosa = memória vazia (o realtime continua).
  private async hydrateBestEffort(): Promise<void> {
    try {
      const rows = await this.prisma.communicationsChatConversation.findMany({
        orderBy: { lastMessageAt: 'desc' },
        take: 200,
      });
      if (rows.length === 0) return;
      const ids = rows.map((r) => r.id);
      const msgRows = await this.prisma.communicationsChatMessage.findMany({
        where: { conversationId: { in: ids } },
        orderBy: { createdAt: 'asc' },
      });
      const byConv = new Map<string, ChatMessage[]>();
      for (const r of msgRows) {
        const list = byConv.get(r.conversationId) ?? [];
        list.push({
          id: r.id,
          conversationId: r.conversationId,
          sender: lowerSender(r.sender),
          authorName: r.authorName,
          body: r.body,
          status: lowerMsgStatus(r.status),
          createdAt: isoOf(r.createdAt),
        });
        byConv.set(r.conversationId, list);
      }
      for (const r of rows) {
        const msgs = byConv.get(r.id) ?? [];
        this.conversations.set(r.id, {
          id: r.id,
          guestToken: r.guestToken,
          visitorName: r.visitorName || 'Visitante',
          visitorEmail: r.visitorEmail,
          origin: lowerOrigin(r.origin),
          triage: lowerTriage(r.triage),
          status: lowerStatus(r.status),
          assignee: r.assignee,
          customerId: r.customerId,
          lastMessageAt: isoOf(r.lastMessageAt),
          unreadAgent: msgs.filter((m) => m.sender === 'visitor' && m.status !== 'read').length,
          unreadVisitor: msgs.filter((m) => m.sender !== 'visitor' && m.status !== 'read').length,
          createdAt: isoOf(r.createdAt),
          updatedAt: isoOf(r.updatedAt),
          archivedAt: r.archivedAt ? isoOf(r.archivedAt) : null,
        });
        this.messages.set(r.id, msgs);
        this.streams.set(r.id, new Subject<ChatEvent>());
      }
    } catch {
      /* boot nunca quebra por causa do histórico */
    }
  }
}
