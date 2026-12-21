import { NextRequest, NextResponse } from "next/server";
import { fetchNodesFirst } from "@/lib/api/backendFailover";

// PC propia, la otra PC y Render: hasta ~24 s si todos tardan al máximo.
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const refreshToken = req.cookies.get("motoshop_refresh")?.value;

  if (!refreshToken) {
    return NextResponse.json({ detail: "No refresh token" }, { status: 401 });
  }

  // Primero la PC del negocio de la cookie, después la otra y Render al final
  // (ver `resolveNodesFirstOrder`). Un 5xx de la PC pasa al siguiente nodo:
  // antes se tomaba como rechazo y, con la PC apagada (530) o su API caída
  // (502, MasVital 2026-12-21), la app sacaba al usuario a los 15 minutos.
  // Un 401 tampoco cierra la búsqueda: el token lo firmó UN backend y, si no
  // compartieran `jwt_secret`, otro nodo podría aceptarlo.
  const tenant = req.cookies.get("motoshop_tenant")?.value ?? null;
  try {
    const { response: resp } = await fetchNodesFirst(
      "/api/auth/refresh",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: refreshToken }),
      },
      { tenant, esDefinitiva: (r) => r.status !== 401 },
    );

    if (!resp.ok) {
      return NextResponse.json({ detail: "Refresh inválido" }, { status: 401 });
    }

    const data = await resp.json();
    const { access_token, refresh_token: newRefresh } = data;

    const res = NextResponse.json({ message: "Token refrescado" });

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

    if (newRefresh) {
      res.cookies.set("motoshop_refresh", newRefresh, {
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
