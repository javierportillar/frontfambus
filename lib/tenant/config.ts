/**
 * Configuración de display para cada tenant.
 * La lista de tenants disponibles viene del backend (JWT + /api/auth/me).
 * Acá solo definimos metadata visual: nombre, descripción, logo, colores.
 */

/**
 * Identidad impresa en la tirilla POS (paridad con SgHermes VImpTiqNet).
 * Valores tomados de la base MySQL de cada tenant. El logo queda fuera de
 * este bloque: se resuelve aparte cuando el usuario lo provea.
 */
export interface TenantReceiptIdentity {
  /** Razón social / nombre impreso en la cabecera (SgHermes Trae_TituTiq). */
  name: string;
  /** Oculta el nombre de la razón social cuando el logo ya identifica el negocio. */
  showName?: boolean;
  /** NIT con dígito de verificación, tal como lo imprime el legacy. */
  nit: string;
  /** Líneas adicionales de la cabecera, en orden de impresión. */
  lines: readonly string[];
  /** Título del documento (ej. "FACTURA DE VENTA POS"). */
  docTitle: string;
}

export interface TenantDisplay {
  slug: string;
  name: string;
  description: string;
  shortDescription: string;
  logo: string; // path relativo a /public/tenants/{slug}/
  favicon: string; // icono cuadrado 192x192 para pestaña del navegador / PWA
  color: string; // color primario (sidebar activo, énfasis, botones primarios)
  accent: string; // color acento (chips, links, detalles)
  surfaceTint: string; // tinte muy claro para fondos secundarios
  receipt: TenantReceiptIdentity;
}

const TENANT_DISPLAY: Record<string, TenantDisplay> = {
  motoshop: {
    slug: "motoshop",
    name: "MotoShop",
    description: "Repuestos de moto, Cali",
    shortDescription: "Repuestos y accesorios para motocicletas",
    logo: "/tenants/motoshop/logo.png",
    favicon: "/tenants/motoshop/favicon.png",
    color: "#7B1818",
    accent: "#C83828",
    surfaceTint: "#FBE9E7",
    receipt: {
      // La razón social es el nombre personal del titular. La marca del negocio
      // ya aparece en el logo y las líneas siguientes identifican a MotoShop.
      name: "LIZETH STEPHANIA PORTILLA ROSERO",
      showName: false,
      nit: "1085320887-9",
      lines: [
        "LIDERES EN REPUESTOS Y MANTENIMIENTO DE MOTOS",
        "Avenida Nueva Creacion Esquina Vargas",
        "Tumaco - Nariño",
        "Tel: 3104101080 / Correo: motoshop@gmail.com",
        "Régimen No responsable de IVA",
      ],
      docTitle: "FACTURA DE VENTA POS",
    },
  },
  masvital: {
    slug: "masvital",
    name: "MasVital",
    description: "Distribuidora de víveres y abarrotes",
    shortDescription: "Víveres, abarrotes y productos esenciales",
    logo: "/tenants/masvital/logo.png",
    favicon: "/tenants/masvital/favicon.png",
    // Colores extraídos del logo "Más Vital Market":
    //   color: verde forestal del texto "Vital" (#204020 levemente ajustado para vibrancia)
    //   accent: verde lima de la hoja decorativa (#709030 ajustado)
    //   surfaceTint: lavado pálido del verde para fondos secundarios
    color: "#1F4E2A",
    accent: "#84A33B",
    surfaceTint: "#E8F1DE",
    receipt: {
      name: "MAS VITAL MARKET",
      nit: "1151970853-6",
      lines: [
        "Tienda Saludable y Funcional",
        "Dir: CL 18 n25-94 esquina Centro",
        "Pasto-Nariño",
        "Tel: 3116978695",
        "No Responsable De IVA",
      ],
      docTitle: "FACTURA DE VENTA POS",
    },
  },
};

export function getTenantDisplay(slug: string): TenantDisplay | undefined {
  return TENANT_DISPLAY[slug];
}

export function getTenantReceipt(slug: string): TenantReceiptIdentity | undefined {
  return TENANT_DISPLAY[slug]?.receipt;
}

export function getAllTenantDisplays(): TenantDisplay[] {
  return Object.values(TENANT_DISPLAY);
}
