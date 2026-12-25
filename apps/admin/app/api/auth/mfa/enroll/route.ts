import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import QRCode from "qrcode";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;

/**
 * BFF `POST /api/auth/mfa/enroll` — cadastra o autenticador (TOTP).
 * Com backend: proxy p/ Nest `POST /v1/auth/mfa/enroll` (exige sessão real).
 * Sem backend: 502 — nunca um segredo demo que finge MFA ativado.
 */
export async function POST(req: NextRequest) {
  const session = req.cookies.get("aurum_session")?.value;
  if (!session) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Não autenticado." }, { status: 401 });
  }
  if (!API_INTERNAL_URL) {
    return NextResponse.json(
      { code: "UPSTREAM_MISSING", message: "API não configurada (API_INTERNAL_URL ausente)." },
      { status: 502 },
    );
  }

  const auth = req.headers.get("authorization");
  const upstream = await fetch(`${API_INTERNAL_URL}/v1/auth/mfa/enroll`, {
    method: "POST",
    headers: { ...(auth ? { Authorization: auth } : {}) },
  });
  const data = (await upstream.json().catch(() => ({}))) as { otpauthUrl?: string };
  if (upstream.ok && data.otpauthUrl) {
    const qrDataUrl = await QRCode.toDataURL(data.otpauthUrl, { width: 256, margin: 1 });
    return NextResponse.json({ ...data, qrDataUrl }, { status: upstream.status });
  }
  return NextResponse.json(data, { status: upstream.status });
}
