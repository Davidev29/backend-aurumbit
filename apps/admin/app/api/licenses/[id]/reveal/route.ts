import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { upstreamAuthHeaders } from "@/lib/api/upstream";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;

/**
 * BFF `POST /api/licenses/:id/reveal` → Nest `POST /v1/licenses/:id/reveal`.
 * Revelação auditada (PROJECT §2): exige `license.read` + MFA, rate-limit 10/h
 * no backend, gera `AuditEvent license.reveal`. Sem endpoint bulk.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = req.cookies.get("aurum_session")?.value ?? "";

  if (API_INTERNAL_URL) {
    // Core `RevealLicenseDto`: {reason?} + `LicenseReadGuard`. Envia escopo
    // `license.read` SEM `x-role: admin` (admin humano exigiria step-up MFA
    // `x-mfa: verified`, que o BFF não pode provar — TODO MFA real).
    const raw = (await req.json().catch(() => ({}))) as { motivo?: unknown; reason?: unknown };
    const reason =
      typeof raw.reason === "string" && raw.reason.trim()
        ? raw.reason.trim()
        : typeof raw.motivo === "string" && raw.motivo.trim()
          ? raw.motivo.trim()
          : undefined;
    const upstream = await fetch(`${API_INTERNAL_URL}/v1/licenses/${encodeURIComponent(params.id)}/reveal`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...upstreamAuthHeaders(session, { withRole: false }),
        "x-scope": "license.read",
        ...forwardIdempotency(req),
      },
      body: JSON.stringify(reason ? { reason } : {}),
    });
    const data = (await upstream.json().catch(() => ({}))) as {
      licenseId?: string;
      key?: string;
      keyMasked?: string;
      revealedAt?: string;
    };
    if (!upstream.ok) {
      return NextResponse.json(data, { status: upstream.status });
    }
    // Estabiliza o contrato da UI (`{key, auditId}`): sem id real do Nest.
    return NextResponse.json(
      {
        key: data.key,
        keyMasked: data.keyMasked,
        auditId: `reveal-${params.id}-${data.revealedAt ?? Date.now()}`,
      },
      { status: upstream.status },
    );
  }

  return NextResponse.json(
    { code: "UPSTREAM_MISSING", message: "API não configurada (API_INTERNAL_URL ausente)." },
    { status: 502 },
  );
}

function forwardIdempotency(req: NextRequest): Record<string, string> {
  const v = req.headers.get("Idempotency-Key") ?? req.headers.get("idempotency-key");
  return v ? { "Idempotency-Key": v } : {};
}
