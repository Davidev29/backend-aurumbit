import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { upstreamAuthJsonHeaders } from "@/lib/api/upstream";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;

function upstreamMissing() {
  return NextResponse.json(
    { code: "UPSTREAM_MISSING", message: "API não configurada (API_INTERNAL_URL ausente)." },
    { status: 502 },
  );
}

/** BFF `GET .../messages` (admin: sessão staff repassada como Bearer; sem ela o Nest devolve FORBIDDEN). */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!API_INTERNAL_URL) return upstreamMissing();
  const session = req.cookies.get("aurum_session")?.value ?? "";
  try {
    const upstream = await fetch(`${API_INTERNAL_URL}/v1/support/conversations/${encodeURIComponent(params.id)}/messages`, {
      headers: upstreamAuthJsonHeaders(session),
    });
    const data = await upstream.json().catch(() => ({}));
    return NextResponse.json(data, { status: upstream.status });
  } catch {
    return NextResponse.json({ code: "UPSTREAM_UNAVAILABLE", message: "Backend indisponível." }, { status: 502 });
  }
}

/** BFF `POST .../messages` — agente envia (o backend persiste). */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!API_INTERNAL_URL) return upstreamMissing();
  const body = (await req.json().catch(() => ({}))) as { sender?: string; authorName?: string; body?: string };
  const session = req.cookies.get("aurum_session")?.value ?? "";
  try {
    const upstream = await fetch(`${API_INTERNAL_URL}/v1/support/conversations/${encodeURIComponent(params.id)}/messages`, {
      method: "POST",
      headers: upstreamAuthJsonHeaders(session),
      body: JSON.stringify({ sender: "agent", authorName: body.authorName ?? "Atendimento", body: body.body ?? "" }),
    });
    const data = await upstream.json().catch(() => ({}));
    return NextResponse.json(data, { status: upstream.status });
  } catch {
    return NextResponse.json({ code: "UPSTREAM_UNAVAILABLE", message: "Backend indisponível." }, { status: 502 });
  }
}
