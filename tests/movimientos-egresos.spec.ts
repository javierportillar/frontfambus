import { test, expect, type Page } from "@playwright/test";

/**
 * Movimientos → Egresos contra un backend simulado.
 *
 * Los datos imitan los comprobantes de egreso reales de MasVital (CE de
 * junio de 2026): débito a la cuenta de gasto, crédito a caja.
 */

function hoyISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const HOY = hoyISO();
const MES = HOY.slice(0, 7);

function linea(item: number, cuenta: string, nombre: string, debito: string, credito: string) {
  return { item, cuenta, nombre_cuenta: nombre, detalle: nombre, debito, credito, nit: "100" };
}

const EGRESOS = [
  {
    numero: "42", prefijo: "CE", documento: "CE42", fecha: HOY, hora: "17:26",
    nit: "100", tercero: "FAMILIA MASVITAL", concepto: "SUMINISTROS DE CAFETERIA",
    total: "7020.00", estado: "B", anulado: false, forma_pago: "", caja: "",
    cuenta: "519525", nombre_cuenta: "Elementos de aseo y cafetería", grupo: "51",
    grupo_nombre: "Gastos de administración", origen_cuenta: "11050501",
    origen_nombre: "Caja general", origen_tipo: "caja", fuente: "en_vivo",
    lineas: [
      linea(1, "519525", "Elementos de aseo y cafetería", "7020.00", "0.00"),
      linea(2, "11050501", "Caja general", "0.00", "7020.00"),
    ],
  },
  {
    numero: "41", prefijo: "CE", documento: "CE41", fecha: `${MES}-01`, hora: "12:19",
    nit: "100", tercero: "FAMILIA MASVITAL", concepto: "PAGO FLETE",
    total: "83700.00", estado: "B", anulado: false, forma_pago: "", caja: "",
    cuenta: "523550", nombre_cuenta: "Transporte, fletes y acarreos", grupo: "52",
    grupo_nombre: "Gastos de ventas", origen_cuenta: "11050501",
    origen_nombre: "Caja general", origen_tipo: "caja", fuente: "respaldo",
    lineas: [
      linea(1, "523550", "Transporte, fletes y acarreos", "83700.00", "0.00"),
      linea(2, "11050501", "Caja general", "0.00", "83700.00"),
    ],
  },
  {
    numero: "40", prefijo: "CE", documento: "CE40", fecha: `${MES}-01`, hora: "09:05",
    nit: "900123", tercero: "DISTRIBUIDORA X", concepto: "ERROR DE DIGITACION",
    total: "52400.00", estado: "A", anulado: true, forma_pago: "", caja: "",
    cuenta: "220505", nombre_cuenta: "Proveedores nacionales", grupo: "22",
    grupo_nombre: "Proveedores", origen_cuenta: "11100501", origen_nombre: "Bancolombia",
    origen_tipo: "banco", fuente: "respaldo", lineas: [],
  },
];

const RESUMEN_MES = {
  totales: { documentos: 2, anulados: 1, total: "90720.00", promedio: "45360.00" },
  por_mes: [{ mes: MES, documentos: 2, anulados: 1, total: "90720.00" }],
  por_grupo: [
    { grupo: "52", nombre: "Gastos de ventas", documentos: 1, total: "83700.00" },
    { grupo: "51", nombre: "Gastos de administración", documentos: 1, total: "7020.00" },
  ],
  por_cuenta: [
    { cuenta: "523550", nombre: "Transporte, fletes y acarreos", grupo: "52", documentos: 1, total: "83700.00" },
    { cuenta: "519525", nombre: "Elementos de aseo y cafetería", grupo: "51", documentos: 1, total: "7020.00" },
  ],
  por_origen: [
    { tipo: "caja", cuenta: "11050501", nombre: "Caja general", documentos: 2, total: "90720.00" },
  ],
  por_tercero: [{ nit: "100", nombre: "FAMILIA MASVITAL", documentos: 2, total: "90720.00" }],
};

function ultimosDoceMeses(): string[] {
  const d = new Date();
  const meses: string[] = [];
  for (let i = 11; i >= 0; i -= 1) {
    const m = new Date(d.getFullYear(), d.getMonth() - i, 1);
    meses.push(`${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`);
  }
  return meses;
}

const TOTALES_MES = [0, 0, 0, 0, 0, 143120, 210500, 98000, 312400, 154000, 87500];

const RESUMEN_12 = {
  ...RESUMEN_MES,
  por_mes: ultimosDoceMeses().map((mes, i) =>
    i === 11
      ? { mes, documentos: 2, anulados: 1, total: "90720.00" }
      : { mes, documentos: TOTALES_MES[i] ? 3 : 0, anulados: 0, total: `${TOTALES_MES[i] ?? 0}.00` },
  ),
};

async function entrarComo(page: Page, role: string, modules: string[] | null): Promise<void> {
  const features = ["ventas-summary", "inventario"];
  await page.context().addCookies([
    { name: "motoshop_token", value: "fake-jwt-for-e2e", domain: "localhost", path: "/" },
    { name: "motoshop_tenant", value: "masvital", domain: "localhost", path: "/" },
  ]);
  await page.addInitScript(({ enabledFeatures, rol, modulos }) => {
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
          allowedModules: modulos,
          returnUrl: null,
        },
        version: 0,
      }),
    );
  }, { enabledFeatures: features, rol: role, modulos: modules });
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        username: "usuario",
        role,
        tenants_allowed: ["masvital"],
        current_tenant: "masvital",
        enabled_features: features,
        allowed_modules: modules,
      },
    }),
  );
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ status: 204 }));
}

async function simularEgresos(page: Page, aviso: string | null = null): Promise<string[]> {
  const pedidos: string[] = [];
  await page.route("**/api/erp/cash/egresos**", async (route) => {
    const url = new URL(route.request().url());
    pedidos.push(`${url.pathname}?${url.searchParams.toString()}`);
    if (url.pathname.endsWith("/resumen")) {
      await route.fulfill({
        json: { desde: url.searchParams.get("desde"), hasta: url.searchParams.get("hasta"), fuente: "mixto", aviso, ...RESUMEN_12 },
      });
      return;
    }
    await route.fulfill({
      json: {
        desde: url.searchParams.get("desde"),
        hasta: url.searchParams.get("hasta"),
        fuente: "mixto",
        aviso,
        total_documentos: EGRESOS.length,
        truncado: false,
        egresos: EGRESOS,
        resumen: RESUMEN_MES,
      },
    });
  });
  return pedidos;
}

test.describe("Movimientos → Egresos", () => {
  test("el gerente con Caja y bancos ve los egresos del mes y su detalle contable", async ({ page }) => {
    await entrarComo(page, "gerente", ["ventas-summary", "erp-cash"]);
    const pedidos = await simularEgresos(page);

    await page.goto("/dashboards/movimientos?modo=egresos");

    const pestaña = page.getByRole("tab", { name: /Egresos/ });
    await expect(pestaña).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("Total egresado")).toBeVisible();
    await expect(page.getByText(/\$\s?90\.720/).first()).toBeVisible();
    await expect(page.getByText("+ 1 anulado")).toBeVisible();
    await expect(page.getByRole("heading", { name: /Egresos por mes/ })).toBeVisible();
    await expect(page.getByRole("list", { name: "Egresos por tipo" })).toContainText("Gastos de ventas");
    await expect(page.getByRole("list", { name: "Egresos por origen del dinero" })).toContainText("Caja (efectivo)");

    expect(pedidos.some((p) => p.startsWith(`/api/erp/cash/egresos?desde=${MES}-01&hasta=${HOY}`))).toBe(true);
    expect(pedidos.some((p) => p.startsWith("/api/erp/cash/egresos/resumen?"))).toBe(true);

    const fila = page.locator("table").getByRole("button", { name: "CE41" });
    await fila.click();
    await expect(page.getByRole("table", { name: /Detalle contable de CE41/ })).toContainText("523550");

    await page.screenshot({ path: "test-results/egresos-desktop.png", fullPage: true });

    // Elegir otro mes en la tabla del histórico pide los egresos de ese mes completo.
    const anterior = ultimosDoceMeses()[10] as string;
    const [anio, mesNum] = anterior.split("-").map(Number) as [number, number];
    const ultimoDia = new Date(anio, mesNum, 0).getDate();
    const botonMes = page.getByRole("table", { name: /Egresos por mes/ }).getByRole("button").nth(1);
    await botonMes.click();
    await expect
      .poll(() => pedidos.some((p) => p.startsWith(`/api/erp/cash/egresos?desde=${anterior}-01&hasta=${anterior}-${ultimoDia}`)))
      .toBe(true);
  });

  test("en el celular la lista se abre en tarjetas", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await entrarComo(page, "gerente", ["ventas-summary", "erp-cash"]);
    await simularEgresos(page, "La PC del negocio no respondió: los egresos de los últimos días salen del respaldo de la nube y pueden faltar los de los últimos minutos.");

    await page.goto("/dashboards/movimientos?modo=egresos");

    await expect(page.getByRole("status")).toContainText("La PC del negocio no respondió");
    const tarjetas = page.getByRole("list", { name: "Comprobantes de egreso" });
    await tarjetas.getByRole("button", { name: /CE42/ }).click();
    await expect(page.getByRole("table", { name: /Detalle contable de CE42/ })).toContainText("519525");

    await page.screenshot({ path: "test-results/egresos-mobile.png", fullPage: true });
  });

  test("el cajero con Caja y bancos no ve la pestaña de egresos", async ({ page }) => {
    await entrarComo(page, "vendedor", ["ventas-summary", "erp-cash"]);
    const pedidos = await simularEgresos(page);

    await page.goto("/dashboards/movimientos?modo=egresos");

    await expect(page.getByRole("tab", { name: /Ventas/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: /Egresos/ })).toHaveCount(0);
    expect(pedidos).toEqual([]);
  });
});
