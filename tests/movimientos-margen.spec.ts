import { test, expect, type Page } from "@playwright/test";

/**
 * Movimientos → Ventas: costo, ganancia y margen sólo para quien tiene permiso.
 *
 * El admin siempre los ve. Gerencia y vendedores, según «Ajustes por rol» en
 * Usuarios (`ve_margen` en /auth/me); mientras el admin no lo cambie, Gerencia
 * lo ve y los vendedores no. Acá la API simulada le manda las cifras
 * completas también a quien no las puede ver: así se prueba que la pantalla no
 * las muestra aunque llegaran. Que el servidor ya las mande en null lo prueba
 * `tests/test_ajustes_roles.py` en motoshopData.
 *
 * Las cifras imitan una factura real de MasVital (FVP-3679, $30.000 de venta,
 * $22.525 de costo, $7.475 de ganancia).
 */

function hoyISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function mesAnterior(mes: string): string {
  const [anio, num] = mes.split("-").map(Number) as [number, number];
  const d = new Date(anio, num - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

const HOY = hoyISO();
const MES = HOY.slice(0, 7);
const DIA = Number(HOY.slice(8, 10));

// Cifras de margen con dígitos que no aparecen en ninguna otra cifra de la pantalla.
const GANANCIA = 7475;
const COSTO = 22525;
const MARGEN_MES = 1_234_567;
const MARGEN_HISTORICO = 2_468_013;
const CIFRAS_DE_MARGEN = [/7\.475/, /22\.525/, /1\.234\.567/, /2\.468\.013/, /24[.,]9\s?%/];

const FACTURA = {
  num_documento: "3679", cod_clase: "FVP", prefijo: "FVP", hora: "11:14",
  cliente: "JULIANA DELGADO", vendedor: "KARO", cod_formapago: "F01",
  nombre_formapago: "Contado/Efectivo", subtotal: 30000, total_descuentos: 0,
  total_iva: 0, total: 30000, total_devoluciones: 0,
  costo_total: COSTO, ganancia: GANANCIA, margen_pct: 24.9,
  items: [
    {
      num_item: 1, cod_producto: "7702", nombre: "PROTEINA WHEY 2LB", cantidad: 1,
      valor_unitario: 30000, descuento_valor: 0, iva_valor: 0, total_detalle: 30000,
      costo_unitario: COSTO, costo_total: COSTO, ganancia: GANANCIA, margen_pct: 24.9,
      cod_bodega: "01", tipo_movimiento: null, documento_devolucion: null,
    },
  ],
  pagos: [{ cod_formapago: "F01", nombre_formapago: "Contado/Efectivo", valor: 30000, referencia: null, es_transferencia: false }],
  valor_transferencia: null,
};

// Respuesta de cada endpoint de /api/metrics, por su último tramo.
const RESPUESTAS = {
  "sales-summary-v2": () => ({
    business_month: MES, max_sales_date: HOY, as_of_business_date: HOY,
    current_month_accumulated: 30000, current_month_days_with_sales: 1,
    previous_month_same_window: { from: null, to: null, amount: 0, delta_pct: null },
    same_month_previous_years: [], ticket_promedio: 30000, num_facturas: 1,
  }),
  "sales-daily-month": (url: URL) => {
    const month = url.searchParams.get("month") ?? MES;
    return {
      month,
      days: month === MES
        ? [{ date: HOY, day: DIA, sales: 30000, invoices: 1, avg_ticket: 30000, accumulated: 30000 }]
        : [],
      total_days_with_sales: month === MES ? 1 : 0,
      as_of_business_date: HOY,
    };
  },
  "sales-day-detail": () => ({
    date: HOY, total_ventas: 30000, total_facturas: 1, ticket_promedio: 30000,
    margen_bruto: GANANCIA, margen_porcentaje: 24.9, items_por_factura: 1,
    ticket_mas_alto: 30000,
    distribucion_horaria: [{ hour: 11, total_ventas: 30000, num_facturas: 1, ticket_promedio: 30000 }],
    hora_pico: 11,
    productos_top: [{ sku: "7702", nombre: "PROTEINA WHEY 2LB", cantidad: 1, valor: 30000 }],
    vendedores_top: [{ nombre_vendedor: "KARO", nit_vendedor: null, total_ventas: 30000, num_facturas: 1, porcentaje: 100 }],
    formas_pago: [{ cod_formapago: "F01", nombre: "Contado/Efectivo", total_ventas: 30000, num_facturas: 1, porcentaje: 100 }],
    comparativas: [],
  }),
  "sales-day-invoices": () => ({
    date: HOY, total_facturas: 1, total_dia: 30000, total_costo: COSTO,
    total_ganancia: GANANCIA, total_items: 1, invoices: [FACTURA],
  }),
  "sales-month-detail": (url: URL) => ({
    month: url.searchParams.get("month") ?? MES,
    margen_bruto: MARGEN_MES, margen_porcentaje: 24.9,
    vendedores_top: [{ nombre_vendedor: "KARO", nit_vendedor: null, total_ventas: 30000, num_facturas: 1, porcentaje: 100 }],
    formas_pago: [{ cod_formapago: "F01", nombre: "Contado/Efectivo", total_ventas: 30000, num_facturas: 1, porcentaje: 100 }],
    mejor_dia: { date: HOY, total_ventas: 30000, num_facturas: 1 },
    peor_dia: { date: HOY, total_ventas: 30000, num_facturas: 1 },
    aceleradores: [], frenadores: [],
  }),
  "sales-history-extended": () => {
    const serie = [
      { mes: mesAnterior(MES), revenue: 5_000_000, margen: MARGEN_HISTORICO - MARGEN_MES, margen_pct: 24.9, facturas: 400, unidades: 900, ticket_promedio: 12500 },
      { mes: MES, revenue: 4_958_100, margen: MARGEN_MES, margen_pct: 24.9, facturas: 380, unidades: 850, ticket_promedio: 13047 },
    ];
    return {
      serie, mejor_mes: serie[0], peor_mes: serie[0], yoy: [],
      total_revenue: 9_958_100, total_margen: MARGEN_HISTORICO,
    };
  },
  "sales-monthly": (url: URL) => ({
    month: url.searchParams.get("month") ?? MES, total_ventas: 30000, total_facturas: 1,
    delta_porcentaje: null, productos_top: [], total_productos: 0,
  }),
  "sales-historical": () => ({ total_ventas: 9_958_100, total_facturas: 780, meses: [], fecha_primera_venta: null }),
  "sales-historical-products": () => ({ items: [], total_skus_con_venta: 0 }),
  "sales-trend": () => ({ periods: 24, items: [] }),
  "product-abc-map": () => ({ window_days: 180, productos: {} }),
  "vendor-data-flag": () => ({
    has_vendor_data: true, facturas_sin_vendedor: 0, facturas_totales: 1, porcentaje_sin_vendedor: 0,
  }),
};

async function entrarComo(page: Page, role: string, veMargen: boolean): Promise<void> {
  const features = ["ventas-summary"];
  await page.context().addCookies([
    { name: "motoshop_token", value: "fake-jwt-for-e2e", domain: "localhost", path: "/" },
    { name: "motoshop_tenant", value: "masvital", domain: "localhost", path: "/" },
  ]);
  // La sesión guardada no trae el ajuste: debe mandar el que llega de /auth/me.
  await page.addInitScript(({ enabledFeatures, rol }) => {
    window.localStorage.setItem(
      "motoshop_auth",
      JSON.stringify({
        state: {
          user: "usuario",
          role: rol,
          isAuthenticated: true,
          currentTenant: "masvital",
          availableTenants: ["masvital"],
          enabledFeatures,
          allowedModules: null,
          returnUrl: null,
        },
        version: 0,
      }),
    );
  }, { enabledFeatures: features, rol: role });

  // Lo que no se simula abajo responde 404 (la vista debe aguantarlo).
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "sin simular" } }));
  await page.route("**/api/metrics/**", async (route) => {
    const url = new URL(route.request().url());
    const nombre = url.pathname.split("/").pop() ?? "";
    const respuesta = Object.hasOwn(RESPUESTAS, nombre)
      ? RESPUESTAS[nombre as keyof typeof RESPUESTAS]
      : undefined;
    if (respuesta) {
      await route.fulfill({ json: respuesta(url) });
    } else {
      await route.fulfill({ status: 404, json: { detail: "sin simular" } });
    }
  });
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        username: "usuario",
        role,
        tenants_allowed: ["masvital"],
        current_tenant: "masvital",
        enabled_features: features,
        allowed_modules: null,
        ve_margen: veMargen,
      },
    }),
  );
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ status: 204 }));
}

async function abrirFactura(page: Page): Promise<void> {
  await page.getByRole("button", { name: /FVP-3679/ }).click();
  await expect(page.getByText("Subtotal:")).toBeVisible();
}

async function irA(page: Page, pestaña: "Diaria" | "Mensual" | "Histórica"): Promise<void> {
  await page.getByRole("button", { name: pestaña, exact: true }).click();
  await expect(page.getByRole("button", { name: pestaña, exact: true })).toHaveAttribute("aria-pressed", "true");
}

test.describe("Movimientos → Ventas · ganancia y margen por permiso", () => {
  test("el admin ve costo, ganancia y margen aunque el ajuste de su rol diga que no", async ({ page }) => {
    await entrarComo(page, "admin", false);
    await page.goto("/dashboards/movimientos");

    // Día (pestaña por defecto): tarjeta, factura y su detalle.
    await expect(page.getByText("Ganancia del día")).toBeVisible();
    await expect(page.getByText(/gana \$\s?7\.475/)).toBeVisible();
    await abrirFactura(page);
    await expect(page.getByText("Costo:")).toBeVisible();
    await expect(page.getByText("Ganancia:")).toBeVisible();
    await expect(page.getByText("Margen:")).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Se compró" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Margen mensual — contexto del día" })).toBeVisible();

    await irA(page, "Mensual");
    await expect(page.getByText("Margen bruto").first()).toBeVisible();
    await expect(page.getByText(/1\.234\.567/).first()).toBeVisible();

    await irA(page, "Histórica");
    await expect(page.getByText("Margen histórico")).toBeVisible();

    await page.screenshot({ path: "test-results/movimientos-margen-admin.png", fullPage: true });
  });

  test("un vendedor sin el permiso ve sus ventas pero ni costo, ni ganancia, ni margen", async ({ page }) => {
    await entrarComo(page, "vendedor", false);
    await page.goto("/dashboards/movimientos");

    await expect(page.getByText("Ventas del día")).toBeVisible();
    await abrirFactura(page);
    await expect(page.getByRole("columnheader", { name: "Se vendió" })).toBeVisible();

    await expect(page.getByText("Ganancia del día")).toHaveCount(0);
    await expect(page.getByText(/gana \$/)).toHaveCount(0);
    await expect(page.getByText("Costo:")).toHaveCount(0);
    await expect(page.getByText("Ganancia:")).toHaveCount(0);
    await expect(page.getByText("Margen:")).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "Se compró" })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "Ganancia" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /Margen mensual/ })).toHaveCount(0);
    for (const cifra of CIFRAS_DE_MARGEN) {
      await expect(page.locator("main")).not.toContainText(cifra);
    }
    await page.screenshot({ path: "test-results/movimientos-margen-vendedor.png", fullPage: true });

    await irA(page, "Mensual");
    await expect(page.getByText("Mejor día")).toBeVisible();
    await expect(page.getByText("Margen bruto")).toHaveCount(0);
    for (const cifra of CIFRAS_DE_MARGEN) {
      await expect(page.locator("main")).not.toContainText(cifra);
    }

    await irA(page, "Histórica");
    await expect(page.getByRole("heading", { name: "Ventas mensuales" })).toBeVisible();
    await expect(page.getByText("Margen histórico")).toHaveCount(0);
    await expect(page.getByText("¿Qué es el margen?")).toHaveCount(0);
    for (const cifra of CIFRAS_DE_MARGEN) {
      await expect(page.locator("main")).not.toContainText(cifra);
    }
  });

  test("un gerente con el permiso lo ve", async ({ page }) => {
    await entrarComo(page, "gerente", true);
    await page.goto("/dashboards/movimientos");

    await expect(page.getByText("Ganancia del día")).toBeVisible();
    await abrirFactura(page);
    await expect(page.getByText("Ganancia:")).toBeVisible();
  });
});
