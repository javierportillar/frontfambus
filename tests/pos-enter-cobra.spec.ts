import { test, expect, type Page } from "@playwright/test";

/**
 * En "Agregar producto", Enter con el campo vacío cobra (igual que F9) si hay
 * productos en el carrito. La pistola sigue agregando: llega con el código.
 *
 * Todo el API está simulado (ninguna petición sale a un backend real).
 */

const ACEITE = {
  sku: "OIL-1",
  name: "ACEITE CASTROL 20W50",
  barcode: "7701234567890",
  price: 40000,
  vatPct: 19,
  ipoPct: 0,
  stock: 24,
  category: "Aceites",
  unit: "FRASCO",
  brand: "Castrol",
};

async function prepararCaja(page: Page): Promise<void> {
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
    if (url.pathname.endsWith("/catalog") || url.pathname.endsWith("/by-code")) {
      return route.fulfill({ status: 404, json: {} });
    }
    const texto = (url.searchParams.get("q") ?? "").trim();
    return route.fulfill({ json: texto === ACEITE.barcode ? [ACEITE] : [] });
  });
}

test.describe("POS · Enter en Agregar producto", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
  });

  test("la pistola agrega y el siguiente Enter abre el cobro", async ({ page }) => {
    await prepararCaja(page);
    await page.goto("/pos");

    const buscador = page.locator("#cart-product-search");

    // Carrito vacío: Enter no cobra.
    await buscador.focus();
    await buscador.press("Enter");
    await expect(page.getByRole("heading", { name: /Finalizar Venta y Cobro/ })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Pistola: código completo + Enter → agrega, no cobra.
    await buscador.fill(ACEITE.barcode);
    await buscador.press("Enter");
    await expect(page.locator("#pos-venta-panel").getByText(ACEITE.name).first()).toBeVisible();
    await expect(buscador).toHaveValue("");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(buscador).toHaveAttribute("placeholder", /Enter para cobrar/);

    // Enter con el campo vacío → cobro, igual que F9.
    await buscador.focus();
    await buscador.press("Enter");
    const cobro = page.locator("dialog[open]");
    await expect(cobro.getByRole("heading", { name: /Finalizar Venta y Cobro/ })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("enter-cobra.png") });
  });
});
