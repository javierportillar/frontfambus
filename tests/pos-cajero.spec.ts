import { test, expect, type Page, type Request } from "@playwright/test";

/**
 * Cambiar el cajero de la venta (pedido del 2026-12-16).
 *
 * La caja elige el cajero entre los vendedores de SgHermes del negocio (el
 * admin ve además, aparte, los usuarios de la app con NIT); la venta lo manda (`cajero_nit`), la tirilla lo imprime y la elección queda
 * fija en la caja al recargar. Con una PC que todavía tiene el backend
 * anterior (404 en /api/pos/cajeros) no se ofrece y todo sigue como antes.
 *
 * Todo el API está simulado (ninguna petición sale a un backend real).
 */

const ACEITE = {
  sku: "OIL-1",
  name: "ACEITE CASTROL 20W50",
  barcode: "7701234567890",
  price: 20000,
  vatPct: 0,
  ipoPct: 0,
  stock: 24,
  category: "Aceites",
  unit: "FRASCO",
  brand: "Castrol",
};

interface ListaSimulada {
  cajeros: { nit: string; nombre: string; origen: "app" | "sghermes"; usuario?: string }[];
  propio: string | null;
}

// Vendedoras de MotoShop en SgHermes (lectura del 2026-12-16).
const CAJEROS: ListaSimulada = {
  cajeros: [
    { nit: "1116274616", nombre: "KAROL NATALIA BURGOS BUSTOS", origen: "sghermes" },
    { nit: "59678982", nombre: "PAOLA ANDREA OTEGA E", origen: "sghermes" },
  ],
  propio: null,
};

// Lo que ve el admin: además, los usuarios de la app con NIT en MotoShop.
const CAJEROS_ADMIN: ListaSimulada = {
  cajeros: [
    { nit: "29121236", nombre: "FRANCIA", origen: "app", usuario: "francia" },
    ...CAJEROS.cajeros,
  ],
  propio: null,
};

async function prepararCaja(
  page: Page,
  opciones: { backendConCajeros: boolean; ventas: Request[]; rol?: "admin" | "vendedor" },
): Promise<void> {
  const rol = opciones.rol ?? "vendedor";
  const lista = rol === "admin" ? CAJEROS_ADMIN : CAJEROS;
  const features = ["ventas-summary", "inventario"];
  await page.context().addCookies([
    { name: "motoshop_token", value: "fake-jwt-for-e2e", domain: "localhost", path: "/" },
    { name: "motoshop_tenant", value: "motoshop", domain: "localhost", path: "/" },
  ]);
  await page.addInitScript(({ enabledFeatures, rol }) => {
    if (window.sessionStorage.getItem("e2e-sesion")) return; // recarga: no pisar la sesión
    window.sessionStorage.setItem("e2e-sesion", "1");
    window.localStorage.setItem(
      "motoshop_auth",
      JSON.stringify({
        state: {
          user: "caja",
          displayName: "CAJA PRINCIPAL",
          role: rol,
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
  }, { enabledFeatures: features, rol });

  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "no simulado" } }));
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        username: "caja",
        display_name: "CAJA PRINCIPAL",
        role: rol,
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
  if (opciones.backendConCajeros) {
    await page.route("**/api/pos/cajeros", (route) => route.fulfill({ json: lista }));
  }
  await page.route("**/api/pos/sales", async (route) => {
    opciones.ventas.push(route.request());
    const cuerpo = route.request().postDataJSON() as { cajero_nit?: string };
    const elegido = lista.cajeros.find((c) => c.nit === cuerpo.cajero_nit);
    await route.fulfill({
      status: 201,
      json: {
        success: true,
        numfven: String(4900 + opciones.ventas.length),
        prefven: "FVP",
        codclase: "S15",
        codcaj: "C1",
        // Un backend viejo no devuelve `cajero`.
        ...(opciones.backendConCajeros
          ? {
              cajero: elegido
                ? { nit: elegido.nit, nombre: elegido.nombre, elegido: true }
                : { nit: "", nombre: "CAJA PRINCIPAL", elegido: false },
            }
          : {}),
      },
    });
  });
}

async function venderEnEfectivo(page: Page): Promise<void> {
  const buscador = page.locator("#cart-product-search");
  await buscador.fill(ACEITE.barcode);
  await buscador.press("Enter");
  await expect(page.locator("#pos-venta-panel").getByText(ACEITE.name).first()).toBeVisible();
  await page.getByRole("button", { name: /Cobrar.*\[F9\]/ }).click();
  const cobro = page.locator("dialog[open]");
  await expect(cobro.getByRole("heading", { name: /Finalizar Venta y Cobro/ })).toBeVisible();
  await expect(cobro.getByLabel("Efectivo Recibido (COP)")).toBeFocused();
  await page.keyboard.type("20000");
  await cobro.getByRole("button", { name: /^Cobrar/ }).click();
}

/** La tirilla (comprobante) que abre la caja al facturar. */
const tirilla = (page: Page) => page.getByRole("dialog", { name: /Comprobante de venta/ });

const shot = (page: Page, nombre: string) =>
  page.screenshot({ path: test.info().outputPath(`${nombre}.png`) });

test.describe("POS · cambiar el cajero de la venta", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
  });

  test("elige otro cajero, queda fijo al recargar y sale en la venta y la tirilla", async ({ page }) => {
    const ventas: Request[] = [];
    await prepararCaja(page, { backendConCajeros: true, ventas });
    await page.goto("/pos");

    const boton = page.getByRole("button", { name: /^Cajero: CAJA PRINCIPAL/ });
    await expect(boton).toBeVisible();
    await boton.click();
    const dialogo = page.getByRole("dialog", { name: "Elegir cajero" });
    await expect(dialogo).toContainText("KAROL NATALIA BURGOS BUSTOS");
    await page.getByRole("searchbox", { name: /Buscar cajero/ }).fill("paola");
    await expect(dialogo).not.toContainText("KAROL NATALIA");
    await shot(page, "1-eligiendo-cajero");
    await dialogo.getByRole("button", { name: /PAOLA ANDREA OTEGA E/ }).click();
    await expect(dialogo).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Cajero: PAOLA ANDREA OTEGA E/ })).toBeVisible();
    // Tras elegir, la caja sigue escaneando.
    await expect(page.locator("#cart-product-search")).toBeFocused();

    // La elección queda fija en la caja.
    await page.reload();
    await expect(page.getByRole("button", { name: /^Cajero: PAOLA ANDREA OTEGA E/ })).toBeVisible();
    await shot(page, "2-cajero-fijo");

    await venderEnEfectivo(page);
    await expect.poll(() => ventas.length).toBe(1);
    expect(ventas[0]!.postDataJSON()).toMatchObject({
      cajero_nit: "59678982",
      cashier: "PAOLA ANDREA OTEGA E",
    });
    // La tirilla imprime el cajero que quedó en la factura.
    await expect(tirilla(page).getByText("Cajero: PAOLA ANDREA OTEGA E", { exact: true })).toBeVisible();
    await shot(page, "3-tirilla");
    await page.getByRole("button", { name: "Cerrar", exact: true }).click();

    // Volver al usuario con sesión: la siguiente venta ya no manda cajero.
    await page.getByRole("button", { name: /^Cajero: PAOLA ANDREA OTEGA E/ }).click();
    await page.getByRole("button", { name: /usuario con sesión/ }).click();
    await expect(page.getByRole("button", { name: /^Cajero: CAJA PRINCIPAL/ })).toBeVisible();
    await venderEnEfectivo(page);
    await expect.poll(() => ventas.length).toBe(2);
    expect(ventas[1]!.postDataJSON()).not.toHaveProperty("cajero_nit");
    await expect(tirilla(page).getByText("Cajero: CAJA PRINCIPAL", { exact: true })).toBeVisible();
  });

  test("el admin ve aparte los usuarios de la app y factura con uno", async ({ page }) => {
    const ventas: Request[] = [];
    await prepararCaja(page, { backendConCajeros: true, ventas, rol: "admin" });
    await page.goto("/pos");

    await page.getByRole("button", { name: /^Cajero: CAJA PRINCIPAL/ }).click();
    const usuarios = page.getByRole("list", { name: "Usuarios de la app" });
    const sghermes = page.getByRole("list", { name: "Vendedores de SgHermes" });
    await expect(usuarios).toContainText("FRANCIA");
    await expect(usuarios).toContainText("francia · 29121236");
    await expect(sghermes).toContainText("KAROL NATALIA BURGOS BUSTOS");
    await expect(sghermes).toContainText("PAOLA ANDREA OTEGA E");
    await shot(page, "4-admin-dos-listas");
    await usuarios.getByRole("button", { name: /FRANCIA/ }).click();
    await expect(page.getByRole("button", { name: /^Cajero: FRANCIA/ })).toBeVisible();

    await venderEnEfectivo(page);
    await expect.poll(() => ventas.length).toBe(1);
    expect(ventas[0]!.postDataJSON()).toMatchObject({ cajero_nit: "29121236" });
    await expect(tirilla(page).getByText("Cajero: FRANCIA", { exact: true })).toBeVisible();
  });

  test("con el backend anterior no ofrece cambiarlo y vende como siempre", async ({ page }) => {
    const ventas: Request[] = [];
    await prepararCaja(page, { backendConCajeros: false, ventas });
    await page.goto("/pos");

    await expect(page.locator("#pos-venta-panel").getByText("CAJA PRINCIPAL")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Cajero:/ })).toHaveCount(0);

    await venderEnEfectivo(page);
    await expect.poll(() => ventas.length).toBe(1);
    expect(ventas[0]!.postDataJSON()).not.toHaveProperty("cajero_nit");
    await expect(tirilla(page).getByText("Cajero: CAJA PRINCIPAL", { exact: true })).toBeVisible();
  });
});
