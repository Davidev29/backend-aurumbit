import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { upstreamAuthJsonHeaders } from "@/lib/api/upstream";
import { STAFF_PERMISSIONS, isStaffEmail, staffMe } from "@/lib/auth/staff";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;

/** Frontend-first (dev): `ADMIN_DEV_OPEN=1` responde um operador dev sem sessão. */
function isDevOpen(): boolean {
  return process.env.ADMIN_DEV_OPEN === "1";
}

/**
 * BFF `GET /api/auth/me` — identidade REAL do operador (`GET /v1/auth/me`).
 *
 * Só staff entra no terminal administrativo: a allowlist `ADMIN_STAFF_EMAILS`
 * (mesma regra do `StaffGuard` no backend) decide. Nada é mock: sem API = 502,
 * sem sessão = 401, conta de cliente = 403.
 */
export async function GET(req: NextRequest) {
  const session = req.cookies.get("aurum_session")?.value;

  if (isDevOpen()) {
    return NextResponse.json({
      id: "dev-open",
      email: "dev@localhost",
      name: "Dev (sem login)",
      mfaRequired: false,
      mfaVerified: false,
      organizationId: "",
      permissions: [...STAFF_PERMISSIONS],
    });
  }

  if (!API_INTERNAL_URL) {
    return NextResponse.json(
      { code: "UPSTREAM_MISSING", message: "API não configurada (API_INTERNAL_URL ausente)." },
      { status: 502 },
    );
  }
  if (!session) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Não autenticado." }, { status: 401 });
  }

  const upstream = await fetch(`${API_INTERNAL_URL}/v1/auth/me`, {
    headers: upstreamAuthJsonHeaders(session),
  });
  const data = (await upstream.json().catch(() => ({}))) as {
    identityId?: string;
    email?: string;
    emailVerified?: boolean;
    mfaEnabled?: boolean;
  };
  if (!upstream.ok) {
    return NextResponse.json(data, { status: upstream.status });
  }

  const email = typeof data.email === "string" ? data.email : "";
  if (!isStaffEmail(email)) {
    return NextResponse.json(
      { code: "STAFF_REQUIRED", message: "Esta conta não tem acesso ao terminal administrativo." },
      { status: 403 },
    );
  }

  return NextResponse.json(
    staffMe({
      id: typeof data.identityId === "string" ? data.identityId : "",
      email,
      mfaEnabled: data.mfaEnabled === true,
    }),
  );
}
