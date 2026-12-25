import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { upstreamAuthJsonHeaders } from "@/lib/api/upstream";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;

/**
 * BFF `PATCH /api/support/conversations/:id` → Nest
 * `PATCH /v1/support/conversations/:id` (arquivar/dados da conversa).
 * Sem upstream: 502 — nunca um store em memória fingindo persistência.
 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  if (!API_INTERNAL_URL) {
    return NextResponse.json(
      { code: "UPSTREAM_MISSING", message: "API não configurada (API_INTERNAL_URL ausente)." },
      { status: 502 },
    );
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const session = req.cookies.get("aurum_session")?.value ?? "";
  try {
    const upstream = await fetch(`${API_INTERNAL_URL}/v1/support/conversations/${encodeURIComponent(params.id)}`, {
      method: "PATCH",
      headers: upstreamAuthJsonHeaders(session),
      body: JSON.stringify(body),
    });
    const data = await upstream.json().catch(() => ({}));
    return NextResponse.json(data, { status: upstream.status });
  } catch {
    return NextResponse.json({ code: "UPSTREAM_UNAVAILABLE", message: "Backend indisponível." }, { status: 502 });
  }
}
