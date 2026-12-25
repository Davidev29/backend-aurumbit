import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { upstreamAuthJsonHeaders } from "@/lib/api/upstream";
import { displayNameFromEmail } from "@/lib/auth/staff";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL;

/**
 * BFF `GET /api/profile` — perfil do operador a partir da identidade REAL do
 * backend (`GET /v1/auth/me`). Campos ainda sem fonte no backend ficam vazios
 * (nunca preenchidos com mock).
 */
export async function GET(req: NextRequest) {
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

  const upstream = await fetch(`${API_INTERNAL_URL}/v1/auth/me`, {
    headers: upstreamAuthJsonHeaders(session),
  });
  const data = (await upstream.json().catch(() => ({}))) as {
    identityId?: string;
    email?: string;
    emailVerified?: boolean;
    mfaEnabled?: boolean;
    createdAt?: string;
  };
  if (!upstream.ok) {
    return NextResponse.json(data, { status: upstream.status });
  }

  const email = typeof data.email === "string" ? data.email : "";
  return NextResponse.json({
    id: data.identityId ?? "",
    nomeExibicao: displayNameFromEmail(email),
    nomeCompleto: displayNameFromEmail(email),
    email,
    emailVerificado: data.emailVerified === true,
    mfaAtivo: data.mfaEnabled === true,
    criadoEm: data.createdAt ?? null,
    // Ainda sem fonte no backend (armazenamento de documentos/foto):
    telefone: "",
    celular: "",
    dataNascimento: null,
    genero: "",
    cargo: "Staff administrativo",
    departamento: "",
    bio: "",
    fotoPreviewUrl: null,
    fotoNome: null,
    endereco: {},
    documentos: [],
    updatedAt: new Date().toISOString(),
  });
}

/**
 * BFF `PATCH /api/profile` — o backend ainda não expõe edição de perfil do
 * operador (`PATCH /v1/users/me`). Responder 501 é melhor que fingir sucesso.
 */
export async function PATCH(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.nomeExibicao === "string" && body.nomeExibicao.trim().length < 2) {
    return NextResponse.json(
      { code: "UNPROCESSABLE", message: "Nome muito curto (mín. 2 caracteres)." },
      { status: 422 },
    );
  }
  if (typeof body.email === "string" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) {
    return NextResponse.json({ code: "UNPROCESSABLE", message: "E-mail inválido." }, { status: 422 });
  }
  return NextResponse.json(
    {
      code: "NOT_IMPLEMENTED",
      message: "Edição de perfil do operador ainda não tem endpoint no backend (PATCH /v1/users/me pendente).",
    },
    { status: 501 },
  );
}
