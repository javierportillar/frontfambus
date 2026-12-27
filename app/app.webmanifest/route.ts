import { NextRequest, NextResponse } from "next/server";
import { manifestDeApp } from "@/lib/pwa/manifest";

/**
 * Manifest según el negocio: el de la dirección (`?negocio=`) o, en la primera
 * carga, el de la cookie. Sólo lleva nombre, colores e íconos públicos.
 */
export function GET(req: NextRequest): NextResponse {
  const slug =
    req.nextUrl.searchParams.get("negocio") ?? req.cookies.get("motoshop_tenant")?.value ?? null;
  return NextResponse.json(manifestDeApp(slug), {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "private, no-cache",
      Vary: "Cookie",
    },
  });
}
