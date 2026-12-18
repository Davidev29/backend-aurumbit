/**
 * Health checks.
 * Contratos do smoke de CI/CD:
 * - GET /health/live  → 200 { status: "ok" } (liveness, sem dependências)
 * - GET /health/ready → 200 { status, database } ou 503 se o banco estiver fora
 */

export type DependencyStatus = "up" | "down";

export interface ReadyPayload {
  status: "ok" | "error";
  database: DependencyStatus;
}

export interface HealthChecker {
  checkDatabase(): Promise<DependencyStatus>;
}

export function buildReadyPayload(database: DependencyStatus): {
  httpStatus: 200 | 503;
  body: ReadyPayload;
} {
  const ok = database === "up";
  return {
    httpStatus: ok ? 200 : 503,
    body: { status: ok ? "ok" : "error", database },
  };
}

export async function buildReady(checker: HealthChecker): Promise<{
  httpStatus: 200 | 503;
  body: ReadyPayload;
}> {
  const database = await checker.checkDatabase().catch((): DependencyStatus => "down");
  return buildReadyPayload(database);
}

export function buildLive(): { httpStatus: 200; body: { status: "ok" } } {
  return { httpStatus: 200, body: { status: "ok" } };
}

/** Timeout helper p/ checks não travarem o /ready (T2 usa ~2s por dependência). */
export async function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
