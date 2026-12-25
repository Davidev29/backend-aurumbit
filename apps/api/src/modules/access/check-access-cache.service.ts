import { Injectable } from '@nestjs/common';

// Cache do check-access (TTL 60s), 100% em memória do processo.
// Cache por processo: nunca foi
// fonte definitiva, só acelerador. Invalidação por TTL em cada processo.
// (outbox access.* → relay), em vez de depender só do TTL.
@Injectable()
export class CheckAccessCacheService {
  private readonly ttlSec = 60;
  private readonly memory = new Map<string, { value: string; exp: number }>();

  static key(
    ownerType: string,
    ownerId: string,
    productId: string,
    featureCode: string,
    channel?: string,
  ): string {
    const ch = channel ?? 'ANY';
    return `access:check:v1:${ownerType}:${ownerId}:${productId}:${featureCode}:${ch}`;
  }

  async get(key: string): Promise<string | null> {
    const hit = this.memory.get(key);
    if (!hit) return null;
    if (Date.now() > hit.exp) {
      this.memory.delete(key);
      return null;
    }
    return hit.value;
  }

  async set(key: string, value: string): Promise<void> {
    this.memory.set(key, { value, exp: Date.now() + this.ttlSec * 1000 });
  }
}
