import { getTenantDisplay } from "@/lib/tenant/config";

/** Color de la barra de estado del teléfono: el mismo de las cabeceras móviles. */
export const COLOR_BARRA_APP = "#FFFFFF";

export function iconoApp(slug: string | null | undefined): string {
  const carpeta = slug && getTenantDisplay(slug) ? `/tenants/${slug}` : "/icons";
  return `${carpeta}/app-180.png`;
}

/** Dirección del manifest; con negocio, la app instalada lleva su nombre e ícono. */
export function hrefManifest(slug: string | null | undefined): string {
  return slug && getTenantDisplay(slug)
    ? `/app.webmanifest?negocio=${encodeURIComponent(slug)}`
    : "/app.webmanifest";
}

/**
 * Manifest de la app instalada.
 *
 * `scope: "/"` es lo que evita la "X" y las barras del navegador en iPhone: sin
 * manifest enlazado iOS no sabe qué páginas son de la app y abre las demás en su
 * navegador integrado. `id` fijo: instalar desde cualquier página es la misma app.
 */
export function manifestDeApp(slug: string | null | undefined): Record<string, unknown> {
  const negocio = slug ? getTenantDisplay(slug) : undefined;
  const carpeta = negocio ? `/tenants/${negocio.slug}` : "/icons";
  return {
    id: "/",
    name: negocio?.name ?? "MotoShop + MasVital",
    short_name: negocio?.name ?? "Portal",
    description: negocio?.shortDescription ?? "Ventas, caja, inventario y análisis de tu negocio",
    lang: "es-CO",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: COLOR_BARRA_APP,
    theme_color: COLOR_BARRA_APP,
    icons: [
      { src: `${carpeta}/app-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `${carpeta}/app-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
      {
        src: `${carpeta}/app-maskable-512.png`,
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
