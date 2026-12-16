import { test, expect, type Page, type Request } from "@playwright/test";

/**
 * Cobro minimizado: mientras el banco verifica la transferencia de una venta,
 * la caja minimiza ese cobro, factura otra venta y luego vuelve al primero
 * con la verificación intacta.
 *
 * Todo el API está simulado (ninguna petición sale a un backend real).
 */

const ACEITE = {
  sku: "OIL-1",
  name: "ACEITE CASTROL 20W50",
  barcode: "7701234567890",
  price: 400000,
  vatPct: 19,
  ipoPct: 0,
  stock: 24,
  category: "Aceites",
  unit: "FRASCO",
  brand: "Castrol",
};

const FILTRO = {
  sku: "FIL-2",
  name: "FILTRO DE AIRE PULSAR",
  barcode: "7709876543210",
  price: 20000,
  vatPct: 0,
  ipoPct: 0,
  stock: 10,
  category: "Filtros",
  unit: "UND",
  brand: "Bajaj",
};

const PRODUCTOS = [ACEITE, FILTRO];

const CANDIDATO = {
  id: "cand-1",
  valor: "476000.00",
  pagadorNombre: "CRISTOPHER BENAMIDES P",
  referencia: "0092055984",
  fecha: "2026-10-21",
};

const JOB_ID = "9f1c2a44-7c0e-4d3a-9c2e-5b6a1d0f3c21";
const EXPIRA_EN = "2099-10-21T12:05:00";

async function prepararCaja(page: Page, banco: { resuelto: boolean }, ventas: Request[]): Promise<void> {
  const features = ["ventas-summary", "inventario"];
  await page.context().addCookies([
    { name: "motoshop_token", value: "fake-jwt-for-e2e", domain: "localhost", path: "/" },
    { name: "motoshop_tenant", value: "motoshop", domain: "localhost", path: "/" },
  ]);
  await page.addInitScript(({ enabledFeatures }) => {
    window.localStorage.setItem(
      "motoshop_auth",
      JSON.stringify({
        state: {
          user: "admin",
          role: "admin",
          isAuthenticated: true,
          currentTenant: "motoshop",
          availableTenants: ["motoshop"],
          enabledFeatures,
          allowedModules: null,
          returnUrl: null,
        },
        version: 0,
      }),
    );
  }, { enabledFeatures: features });

  // Primero el comodín (Playwright prueba las rutas de la última a la primera):
  // nada que no esté simulado abajo llega a un backend.
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "no simulado" } }));

  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        username: "admin",
        role: "admin",
        tenants_allowed: ["motoshop"],
        current_tenant: "motoshop",
        enabled_features: features,
        allowed_modules: null,
      },
    }),
  );
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ status: 204 }));

  await page.route("**/api/pos/products**", (route) => {
    const url = new URL(route.request().url());
    // Sin copia local ni búsqueda por código: la caja cae a la búsqueda.
    if (url.pathname.endsWith("/catalog") || url.pathname.endsWith("/by-code")) {
      return route.fulfill({ status: 404, json: {} });
    }
    const texto = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const encontrados = PRODUCTOS.filter(
      (p) => p.barcode === texto || p.sku.toLowerCase() === texto || p.name.toLowerCase().includes(texto),
    );
    return route.fulfill({ json: encontrados });
  });

  // Banco: el job sigue "ejecutando" hasta que la prueba lo resuelve.
  await page.route("**/api/erp/bank/verificaciones**", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({ status: 202, json: { job_id: JOB_ID, estado: "en_cola", expira_en: EXPIRA_EN } });
      return;
    }
    await route.fulfill({
      json: banco.resuelto
        ? {
            job_id: JOB_ID,
            estado: "resuelto",
            expira_en: EXPIRA_EN,
            resultado: {
              ventana: { desde: "2026-10-21", hasta: "2026-10-21" },
              nodo: "nodo-motoshop",
              movimientos: 3,
              candidatos: 1,
              candidato: CANDIDATO,
            },
          }
        : {
            job_id: JOB_ID,
            estado: "ejecutando",
            expira_en: EXPIRA_EN,
            resultado: { progreso: { paso: "consultando_movimientos", pct: 40 } },
          },
    });
  });

  await page.route("**/api/pos/sales", async (route) => {
    ventas.push(route.request());
    await route.fulfill({
      json: { numfven: String(4800 + ventas.length), codclase: "S15", prefijo: "POS" },
    });
  });
}

async function agregar(page: Page, codigo: string, nombre: string): Promise<void> {
  const buscador = page.locator("#cart-product-search");
  await buscador.fill(codigo);
  await buscador.press("Enter");
  await expect(page.locator("#pos-venta-panel").getByText(nombre).first()).toBeVisible();
}

const shot = (page: Page, nombre: string) =>
  page.screenshot({ path: test.info().outputPath(`${nombre}.png`) });

test.describe("POS · cobro minimizado", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
  });

  test("minimiza un cobro en verificación, factura otra venta y vuelve al primero", async ({ page }) => {
    const banco = { resuelto: false };
    const ventas: Request[] = [];
    await prepararCaja(page, banco, ventas);
    await page.goto("/pos");

    // Venta 1: transferencia en verificación.
    await agregar(page, ACEITE.barcode, ACEITE.name);
    await page.getByRole("button", { name: /Cobrar.*\[F9\]/ }).click();
    const cobro = page.locator("dialog[open]");
    await expect(cobro.getByRole("heading", { name: /Finalizar Venta y Cobro/ })).toBeVisible();
    await cobro.getByRole("button", { name: /Transferencia/ }).click();
    await cobro.getByRole("button", { name: /Verificar/ }).click();
    await expect(cobro.getByRole("button", { name: /Consultando/ })).toBeVisible();
    await shot(page, "1-verificando");

    // Minimizar: la caja queda en una venta nueva y el cobro, en una tarjeta.
    await cobro.getByRole("button", { name: /Minimizar y atender otra venta/ }).click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    const tarjeta = page.getByTestId("pos-cobro-minimizado");
    await expect(tarjeta).toContainText("Cobro de Venta 1");
    await expect(tarjeta).toContainText("Verificando la transferencia");
    await expect(page.getByRole("tab", { name: /Venta 1/ })).toContainText("En cobro");
    await expect(page.getByRole("tab", { name: /Venta 2/ })).toHaveAttribute("aria-selected", "true");
    await shot(page, "2-minimizado");

    // Venta 2: se factura en efectivo mientras el banco sigue consultando.
    await agregar(page, FILTRO.barcode, FILTRO.name);
    await page.getByRole("button", { name: /Cobrar.*\[F9\]/ }).click();
    await expect(cobro.getByText(/Venta 2 ·/)).toBeVisible();
    // El efectivo recibido abre vacío y con el foco: se escribe sin borrar nada.
    const efectivo = cobro.getByLabel("Efectivo Recibido (COP)");
    await expect(efectivo).toHaveValue("");
    await expect(efectivo).toBeFocused();
    await expect(cobro.getByRole("button", { name: /^Cobrar/ })).toBeDisabled();
    await shot(page, "2b-efectivo-vacio");
    await page.keyboard.type("50000");
    await expect(page.getByTestId("pos-payment-aviso")).toContainText(/Devolver \$\s?30\.000/);
    await cobro.getByRole("button", { name: /^Cobrar/ }).click();
    await expect.poll(() => ventas.length).toBe(1);
    expect(ventas[0]!.postDataJSON()).toMatchObject({
      items: [expect.objectContaining({ id: "FIL-2" })],
      payments: [expect.objectContaining({ method: "EFECTIVO" })],
    });
    await page.getByRole("button", { name: "Cerrar", exact: true }).click();
    await expect(tarjeta).toContainText("Verificando la transferencia");

    // El banco encuentra el pago con el cobro minimizado.
    banco.resuelto = true;
    await expect(tarjeta).toContainText("Transferencia verificada", { timeout: 15_000 });
    await shot(page, "3-verificada-minimizado");

    // Volver al cobro: la verificación y la referencia siguen ahí.
    await tarjeta.getByRole("button", { name: "Abrir cobro" }).click();
    const confirmacion = cobro.getByTestId("bank-verification-confirmation");
    await expect(confirmacion).toBeVisible();
    await expect(confirmacion).toContainText("CRISTOPHER BENAMIDES P");
    await expect(confirmacion).toContainText("0092055984");
    await shot(page, "4-reabierto");
    await cobro.getByRole("button", { name: /^Cobrar/ }).click();

    await expect.poll(() => ventas.length).toBe(2);
    expect(ventas[1]!.postDataJSON()).toMatchObject({
      items: [expect.objectContaining({ id: "OIL-1" })],
      customer: expect.objectContaining({ name: "CRISTOPHER BENAMIDES P" }),
      payments: [expect.objectContaining({ method: "TRANSFERENCIA", reference: "0092055984" })],
    });
    await expect(tarjeta).toHaveCount(0);
  });
});
