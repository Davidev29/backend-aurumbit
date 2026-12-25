import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { upstreamAuthJsonHeaders } from "@/lib/api/upstream";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;

/** BFF typing/read/PATCH do admin — repassa ao Nest com a sessão staff; sem upstream, 200 honesto (transiente). */
async function passthrough(req: NextRequest, id: string, suffix: string, method: string) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const session = req.cookies.get("aurum_session")?.value ?? "";
  if (API_INTERNAL_URL) {
    try {
      const upstream = await fetch(`${API_INTERNAL_URL}/v1/support/conversations/${encodeURIComponent(id)}/${suffix}`, {
        method,
        headers: upstreamAuthJsonHeaders(session),
        body: JSON.stringify(body),
      });
      const data = await upstream.json().catch(() => ({ ok: true }));
      return NextResponse.json(data, { status: upstream.status });
    } catch {
      return NextResponse.json({ code: "UPSTREAM_UNAVAILABLE", message: "Backend indisponível." }, { status: 502 });
    }
  }
  return NextResponse.json(
    { code: "UPSTREAM_MISSING", message: "API não configurada (API_INTERNAL_URL ausente)." },
    { status: 502 },
  );
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  return passthrough(req, params.id, "typing", "POST");
}
