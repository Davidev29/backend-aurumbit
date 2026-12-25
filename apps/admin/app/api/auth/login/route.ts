import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isStaffEmail, staffMe } from "@/lib/auth/staff";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;
const SESSION_COOKIE = "aurum_session";
const REFRESH_COOKIE = "ab_refresh";
const CLAIMS_COOKIE = "aurum_claims";

function cookieOpts(maxAge?: number) {
  return {
    httpOnly: true as const,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAge ?? 60 * 60 * 8,
  };
}

/**
 * BFF `POST /api/auth/login` — proxy p/ Nest `POST /v1/auth/login`.
 *
 * Sessão em cookies httpOnly (nunca expõe token ao JS) e identidade REAL do
 * operador (`GET /v1/auth/me`). Contas que não são staff (`ADMIN_STAFF_EMAILS`)
 * são recusadas com 403 antes de qualquer cookie ser gravado.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { email?: string; password?: string };

  if (!API_INTERNAL_URL) {
    return NextResponse.json(
      { code: "UPSTREAM_MISSING", message: "API não configurada (API_INTERNAL_URL ausente)." },
      { status: 502 },
    );
  }
  if (!body.email || !body.password) {
    return NextResponse.json({ code: "BAD_REQUEST", message: "Informe e-mail e senha." }, { status: 400 });
  }

  const upstream = await fetch(`${API_INTERNAL_URL}/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await upstream.json().catch(() => ({}))) as {
    mfaRequired?: boolean;
    mfaTicket?: string;
    accessToken?: string;
    refreshToken?: string;
    expiresIn?: number;
    message?: string;
  };
  if (!upstream.ok) {
    return NextResponse.json(data, { status: upstream.status });
  }
  if (data.mfaRequired === true) {
    return NextResponse.json({ ok: false, mfaRequired: true, mfaTicket: data.mfaTicket });
  }
  if (typeof data.accessToken !== "string" || !data.accessToken) {
    return NextResponse.json(
      { code: "UPSTREAM_UNAVAILABLE", message: "Login sem token — tente novamente." },
      { status: 502 },
    );
  }

  // Identidade real do operador (o token recém-emitido é a credencial).
  const meUpstream = await fetch(`${API_INTERNAL_URL}/v1/auth/me`, {
    headers: { Authorization: `Bearer ${data.accessToken}` },
  });
  const who = (await meUpstream.json().catch(() => ({}))) as {
    identityId?: string;
    email?: string;
    mfaEnabled?: boolean;
  };
  if (!meUpstream.ok) {
    return NextResponse.json(who, { status: meUpstream.status });
  }
  const email = typeof who.email === "string" && who.email ? who.email : String(body.email);
  if (!isStaffEmail(email)) {
    return NextResponse.json(
      { code: "STAFF_REQUIRED", message: "Esta conta não tem acesso ao terminal administrativo." },
      { status: 403 },
    );
  }

  const me = staffMe({
    id: typeof who.identityId === "string" ? who.identityId : "",
    email,
    mfaEnabled: who.mfaEnabled === true,
  });
  const res = NextResponse.json({ ok: true, mfaRequired: false, me });
  res.cookies.set(SESSION_COOKIE, data.accessToken, cookieOpts(15 * 60));
  if (typeof data.refreshToken === "string" && data.refreshToken) {
    res.cookies.set(REFRESH_COOKIE, data.refreshToken, { ...cookieOpts(30 * 24 * 3600), path: "/api/auth" });
  }
  res.cookies.set(CLAIMS_COOKIE, JSON.stringify(me.permissions), { ...cookieOpts(), httpOnly: false });
  return res;
}
