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
 * BFF `POST /api/auth/mfa/verify {code, ticket?}` — confirma o código TOTP.
 * Aceita ticket SEM sessão (o login com MFA não seta cookies — só o ticket).
 * Real: proxy p/ Nest; em sucesso (LoginResult) seta os cookies de sessão
 * como o login direto. Sem backend (mock): aceita qualquer 6 dígitos.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { code?: string; ticket?: string };
  const session = req.cookies.get(SESSION_COOKIE)?.value;

  if (API_INTERNAL_URL) {
    if (!body.ticket && !session) {
      return NextResponse.json({ code: "UNAUTHORIZED", message: "Não autenticado." }, { status: 401 });
    }
    const upstream = await fetch(`${API_INTERNAL_URL}/v1/auth/mfa/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await upstream.json().catch(() => ({}))) as {
      accessToken?: string;
      refreshToken?: string;
      code?: string;
      message?: string;
    };
    if (!upstream.ok) {
      return NextResponse.json(data, { status: upstream.status });
    }
    // Sucesso = LoginResult: materializa a sessão com a identidade REAL.
    if (typeof data.accessToken === "string" && data.accessToken) {
      const meUpstream = await fetch(`${API_INTERNAL_URL}/v1/auth/me`, {
        headers: { Authorization: `Bearer ${data.accessToken}` },
      });
      const who = (await meUpstream.json().catch(() => ({}))) as {
        identityId?: string;
        email?: string;
        mfaEnabled?: boolean;
      };
      const email = typeof who.email === "string" ? who.email : "";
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
    return NextResponse.json(data, { status: upstream.status });
  }

  // Sem upstream não há verificação real de MFA: nunca aceitar código no escuro.
  return NextResponse.json(
    { code: "UPSTREAM_MISSING", message: "API não configurada (API_INTERNAL_URL ausente)." },
    { status: 502 },
  );
}
