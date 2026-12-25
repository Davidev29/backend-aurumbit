import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { upstreamAuthJsonHeaders } from "@/lib/api/upstream";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;

/**
 * BFF `POST /api/licenses/:id/renew` → Nest `POST /v1/licenses/:id/renew`.
 * Renovação em graça mantém continuidade (`starts_at = max(now, expires_at)` —
 * PROJECT §1). Exige `license.adjust`. Sem financeiro real.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = req.cookies.get("aurum_session")?.value ?? "";

  if (API_INTERNAL_URL) {
    // Core `RenewLicenseDto`: {kind?: monthly|annual} — omitido herda da
    // anterior. Mapeia o `{months: 1|12}` da UI.
    const raw = (await req.json().catch(() => ({}))) as { months?: unknown };
    const kind = raw.months === 12 ? "annual" : raw.months === 1 ? "monthly" : undefined;
    const upstream = await fetch(`${API_INTERNAL_URL}/v1/licenses/${encodeURIComponent(params.id)}/renew`, {
      method: "POST",
      headers: {
        ...upstreamAuthJsonHeaders(session),
        ...forwardIdempotency(req),
      },
      body: JSON.stringify(kind ? { kind } : {}),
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
