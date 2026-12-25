import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { upstreamAuthHeaders } from "@/lib/api/upstream";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;

/**
 * BFF `GET /api/support/conversations` → Nest `GET /v1/support/conversations` (JWT).
 * Repassa a sessão staff (`aurum_session` → `Authorization: Bearer`).
 * Sem upstream: 502 explícito (nunca uma fila fictícia).
 */
export async function GET(req: NextRequest) {
  const session = req.cookies.get("aurum_session")?.value ?? "";
  // `?archived=true` alimenta a gaveta de arquivados (lixeira auditável).
  const archived = req.nextUrl.searchParams.get("archived") === "true" ? "?archived=true" : "";
  if (!API_INTERNAL_URL) {
    return NextResponse.json(
      { code: "UPSTREAM_MISSING", message: "API não configurada (API_INTERNAL_URL ausente)." },
      { status: 502 },
    );
  }
  try {
    const upstream = await fetch(`${API_INTERNAL_URL}/v1/support/conversations${archived}`, {
      headers: upstreamAuthHeaders(session),
    });
    const data = await upstream.json().catch(() => ({}));
    return NextResponse.json(data, { status: upstream.status });
  } catch {
    return NextResponse.json(
      { code: "UPSTREAM_UNAVAILABLE", message: "Backend indisponível. Tente novamente." },
      { status: 502 }
    );
  }
}
