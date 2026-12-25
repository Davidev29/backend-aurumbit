import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { upstreamAuthJsonHeaders } from "@/lib/api/upstream";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;

/**
 * BFF `POST /api/licenses/:id/revoke` → Nest `POST /v1/licenses/:id/revoke`.
 * Revogação: bump `token_version`, invalida JWTs/offline-tokens no próximo
 * online (PROJECT §2). Exige `license.adjust` + confirmação explícita.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = req.cookies.get("aurum_session")?.value ?? "";

  if (API_INTERNAL_URL) {
    // Core `LicenseReasonDto`: {reason≥10, replacedBy?} (whitelist estrita,
    // sem `actor` — o ator vem de `x-actor-id`/x-role no Nest).
    const raw = (await req.json().catch(() => ({}))) as { motivo?: unknown; reason?: unknown };
    const reason =
      typeof raw.reason === "string" ? raw.reason : typeof raw.motivo === "string" ? raw.motivo : "";
    const upstream = await fetch(`${API_INTERNAL_URL}/v1/licenses/${encodeURIComponent(params.id)}/revoke`, {
      method: "POST",
      headers: {
        ...upstreamAuthJsonHeaders(session),
        ...forwardIdempotency(req),
      },
      body: JSON.stringify({ reason }),
    });
    const data = await upstream.json().catch(() => ({}));
    return NextResponse.json(data, { status: upstream.status });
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
