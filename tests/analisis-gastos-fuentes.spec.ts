import { test, expect, type Page } from "@playwright/test";

/**
 * Análisis → Gastos operativos: egresos de SgHermes + gastos cargados a mano,
 * contra un backend simulado. Las cuentas imitan las de MasVital (aseo 519525
 * pagado a "FAMILIA MASVITAL", proveedores 220505, egresos que salen y entran
 * a la misma caja, pedidos de Gaseosas Lux registrados como flete).
 */

function mesISO(offset: number): string {
  const d = new Date();
  const m = new Date(d.getFullYear(), d.getMonth() + offset, 1);
  return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`;
}

const MES = mesISO(0);
const ANTERIOR = mesISO(-1);

const FUENTES = {
  desde: mesISO(-5),
  hasta: MES,
  fuente_egresos: "mixto",
  aviso: null,
  meses: [
    ...[-5, -4, -3, -2].map((o) => ({
      mes: mesISO(o), categorias: [], total: 0, total_sghermes: 0, total_manual: 0,
      no_gasto: 0, por_clasificar: 0,
    })),
    {
      mes: ANTERIOR,
      categorias: [
        { categoria: "arriendo", sghermes: 2500000, manual: 2500000, fuente: "auto", usa: "sghermes", monto: 2500000 },
        { categoria: "nomina", sghermes: 0, manual: 5000000, fuente: "auto", usa: "manual", monto: 5000000 },
        { categoria: "otros", sghermes: 50000, manual: 0, fuente: "auto", usa: "sghermes", monto: 50000 },
      ],
      total: 7550000,
      total_sghermes: 2550000,
      total_manual: 5000000,
      no_gasto: 1000000,
      por_clasificar: 44300,
    },
    {
      mes: MES, categorias: [], total: 0, total_sghermes: 0, total_manual: 0,
      no_gasto: 0, por_clasificar: 0,
    },
  ],
  cuentas: [
    {
      clave: "misma:11050501", editable: false, cuenta: "11050501", nombre: "Caja general",
      tipo: "por_clasificar", categoria: null,
      motivo: "Sale y entra a la misma cuenta: SgHermes no dice en qué se gastó. Clasificalo por tercero",
      regla: "defecto", total: 14300, documentos: 1, por_mes: { [ANTERIOR]: 14300 },
    },
    {
      cuenta: "233595", nombre: "Otros costos y gastos por pagar", tipo: "por_clasificar",
      categoria: null, motivo: "Depende de qué se pagó: asignalo una vez", regla: "defecto",
      total: 30000, documentos: 1, por_mes: { [ANTERIOR]: 30000 },
    },
    {
      cuenta: "512010", nombre: "Arrendamientos construcciones", tipo: "gasto",
      categoria: "arriendo", motivo: "", regla: "defecto",
      total: 2500000, documentos: 1, por_mes: { [ANTERIOR]: 2500000 },
    },
    {
      cuenta: "519525", nombre: "Elementos de aseo y cafetería", tipo: "gasto",
      categoria: "otros", motivo: "", regla: "defecto",
      total: 50000, documentos: 2, por_mes: { [ANTERIOR]: 50000 },
    },
    {
      cuenta: "220505", nombre: "Proveedores nacionales", tipo: "no_gasto", categoria: null,
      motivo: "Ya está en el costo de la mercancía vendida", regla: "defecto",
      total: 1000000, documentos: 1, por_mes: { [ANTERIOR]: 1000000 },
    },
  ],
  terceros: [
    {
      nit: "59312669", nombre: "JENNY ARMERO", valor: null, tipo: null, categoria: null,
      total: 14300, documentos: 1, por_mes: { [ANTERIOR]: 14300 },
      por_clasificar_por_mes: { [ANTERIOR]: 14300 },
    },
    {
      nit: "890301884", nombre: "GASESOSAS LUX SAS", valor: null, tipo: null, categoria: null,
      total: 44499, documentos: 1, por_mes: { [ANTERIOR]: 44499 }, por_clasificar_por_mes: {},
    },
    {
      nit: "800", nombre: "MILDAN", valor: "transporte", tipo: "gasto", categoria: "transporte",
      total: 92000, documentos: 1, por_mes: { [ANTERIOR]: 92000 }, por_clasificar_por_mes: {},
    },
  ],
  fuentes_categoria: {
    arriendo: "auto", nomina: "auto", servicios: "auto", mantenimiento: "auto",
    marketing: "auto", impuestos: "auto", combustible: "auto", transporte: "auto",
    papeleria: "auto", seguros: "auto", otros: "auto",
  },
};

async function entrar(page: Page, role: "gerente" | "vendedor"): Promise<unknown[]> {
  await page.context().addCookies([
    { name: "motoshop_token", value: "fake-jwt-for-e2e", domain: "localhost", path: "/" },
    { name: "motoshop_tenant", value: "masvital", domain: "localhost", path: "/" },
  ]);
  await page.addInitScript((rol) => {
    window.localStorage.setItem("motoshop_auth", JSON.stringify({
      state: {
        user: "usuario", role: rol, isAuthenticated: true, currentTenant: "masvital",
        availableTenants: ["masvital"], enabledFeatures: ["analisis", "ventas-summary"],
        allowedModules: ["analisis"], returnUrl: null,
      },
      version: 0,
    }));
  }, role);
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: {
    username: "usuario", role, tenants_allowed: ["masvital"], current_tenant: "masvital",
    enabled_features: ["analisis", "ventas-summary"], allowed_modules: ["analisis"],
  } }));
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ status: 204 }));

  const reglas: unknown[] = [];
  await page.route("**/api/gastos/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/gastos/fuentes") {
      await route.fulfill({ json: FUENTES });
      return;
    }
    if (url.pathname === "/api/gastos/reglas" && route.request().method() === "PUT") {
      reglas.push(route.request().postDataJSON());
      await route.fulfill({ status: 204 });
      return;
    }
    await route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.route(/\/api\/gastos(\?.*)?$/, (route) => route.fulfill({ json: { items: [], total: 0 } }));
  return reglas;
}

test.describe("Análisis → Gastos desde SgHermes", () => {
  test("el gerente ve de dónde sale cada gasto y clasifica una cuenta", async ({ page }) => {
    const reglas = await entrar(page, "gerente");
    await page.goto("/dashboards/analisis?tab=gastos");

    const panel = page.getByTestId("gastos-fuentes");
    await expect(panel.getByRole("heading", { name: "Gastos desde SgHermes" })).toBeVisible();
    // Abre el último mes con datos (el anterior), no el mes en curso vacío.
    const tabla = panel.getByRole("table", { name: /Gastos de/ });
    await expect(tabla).toContainText("Arriendo");
    await expect(tabla).toContainText(/7\.550\.000/);
    await expect(tabla.getByRole("columnheader", { name: "En el balance" })).toBeVisible();
    await expect(panel.getByText(/sin clasificar: no se cuentan/)).toContainText(/44\.300/);
    await expect(panel.getByText(/que no son gasto/)).toContainText(/1\.000\.000/);
    await expect(panel.getByRole("table", { name: /Cuentas de los egresos/ })).toContainText(
      "Ya está en el costo de la mercancía vendida",
    );

    // Lo que sale y entra a la misma caja no se clasifica por cuenta: va por tercero.
    await expect(panel.getByText(/Sale y entra a la misma cuenta/)).toBeVisible();
    await expect(panel.getByLabel("Cómo cuenta la cuenta 11050501")).toHaveCount(0);
    const terceros = panel.getByRole("table", { name: /Terceros de los egresos/ });
    await expect(terceros).toContainText(/14\.300 por clasificar/);
    await expect(terceros.getByRole("row").nth(1)).toContainText("JENNY ARMERO");
    await expect(panel.getByLabel("Cómo cuentan los egresos de MILDAN")).toHaveValue("transporte");
    await expect(panel.getByText(/terceros con regla propia no se suman aquí/)).toBeVisible();

    await page.screenshot({ path: "test-results/gastos-fuentes-desktop.png", fullPage: true });

    await panel.getByLabel("Fuente de Nómina").selectOption("manual");
    await expect.poll(() => reglas.length).toBe(1);
    expect(reglas[0]).toEqual({ tipo: "categoria", clave: "nomina", valor: "manual" });

    await panel.getByLabel("Cómo cuenta la cuenta 233595").selectOption("servicios");
    await expect.poll(() => reglas.length).toBe(2);
    expect(reglas[1]).toEqual({ tipo: "cuenta", clave: "233595", valor: "servicios" });

    await panel.getByLabel("Cómo cuentan los egresos de GASESOSAS LUX SAS").selectOption("no_gasto");
    await expect.poll(() => reglas.length).toBe(3);
    expect(reglas[2]).toEqual({ tipo: "tercero", clave: "890301884", valor: "no_gasto" });

    await panel.getByLabel("Cómo cuentan los egresos de MILDAN").selectOption("");
    await expect.poll(() => reglas.length).toBe(4);
    expect(reglas[3]).toEqual({ tipo: "tercero", clave: "800", valor: null });
  });

  test("un vendedor ve las fuentes pero no puede cambiarlas", async ({ page }) => {
    await entrar(page, "vendedor");
    await page.goto("/dashboards/analisis?tab=gastos");

    const panel = page.getByTestId("gastos-fuentes");
    await expect(panel.getByRole("table", { name: /Gastos de/ })).toContainText("Nómina");
    await expect(panel.getByRole("combobox")).toHaveCount(0);
  });

  test("en el celular las tablas se pueden recorrer", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await entrar(page, "gerente");
    await page.goto("/dashboards/analisis?tab=gastos");
    await expect(page.getByTestId("gastos-fuentes").getByRole("table", { name: /Gastos de/ })).toBeVisible();
    await page.screenshot({ path: "test-results/gastos-fuentes-mobile.png", fullPage: true });
  });
});
