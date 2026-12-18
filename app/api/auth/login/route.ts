import { NextRequest, NextResponse } from "next/server";
import { fetchNodesFirst } from "@/lib/api/backendFailover";

// PC propia, la otra PC y Render: hasta ~24 s si todos tardan al máximo.
export const maxDuration = 60;

function decodeToken(token: string): Record<string, unknown> {
  try {
    const b64 = token.split(".")[1] ?? "";
    return JSON.parse(Buffer.from(b64, "base64").toString("utf-8"));
  } catch {
    return {};
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { username, password } = body;

  if (!username || !password) {
    return NextResponse.json(
      { detail: "Usuario y contraseña requeridos" },
      { status: 400 },
    );
  }

  try {
    // Las PCs primero y Render al final (ver `resolveNodesFirstOrder`). Un 401
    // de una PC es definitivo: valida contra Supabase igual que Render.
    const tenant = req.cookies.get("motoshop_tenant")?.value ?? null;
    const { response: resp } = await fetchNodesFirst(
      `/api/auth/login`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      },
      { tenant },
    );

    if (!resp.ok) {
      if (resp.status >= 500) {
        return NextResponse.json(
          { detail: "Servidor temporalmente no disponible o suspendido. Intente nuevamente." },
          { status: 503 },
        );
      }
      const error = await resp.json().catch(() => ({ detail: "Credenciales inválidas" }));
      return NextResponse.json(error, { status: resp.status });
    }

    const data = await resp.json();
    const { access_token, refresh_token } = data;

    const payload = decodeToken(access_token);
    const sub = (payload.sub as string) ?? username;
    const role = (payload.role as string) ?? "vendedor";

    const res = NextResponse.json({
      user: username,
      sub,
      role,
      message: "Login exitoso",
    });

    // La cookie del access token vive lo mismo que el refresh (7 días), NO los
    // 15 minutos del JWT. Antes caducaba a los 15 min y el middleware —que sólo
    // mira que la cookie exista— redirigía a /login en la siguiente navegación
    // (o en el prefetch que dispara pasar el mouse por el menú lateral), aunque
    // el refresh token siguiera válido. La vigencia real la sigue imponiendo el
    // `exp` del JWT: la API responde 401 y `apiFetch` refresca.
    res.cookies.set("motoshop_token", access_token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 24 * 60 * 60,
    });

    if (refresh_token) {
      res.cookies.set("motoshop_refresh", refresh_token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 7 * 24 * 60 * 60,
      });
    }

    return res;
  } catch {
    return NextResponse.json(
      { detail: "No se pudo conectar con el servidor" },
      { status: 502 },
    );
  }
}
