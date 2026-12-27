import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * Versión móvil como app (pedido del 2026-12-27).
 *
 * En iPhone salían la "X" y las barras del navegador porque el sitio no
 * enlazaba su manifest, y en la caja las barras propias se tapaban entre sí.
 *
 * Todo el API está simulado (ninguna petición sale a un backend real).
 */

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const FEATURES = ["chat-ia", "ventas-summary", "inventario"];
const KOMBUCHA = {
  sku: "7709232644312",
  name: "KOMBUCHA ARTESANAL DE MARACUYA",
  barcode: "7709232644312",
  price: 18500,
  vatPct: 19,
  ipoPct: 0,
  stock: 6,
  category: "Bebidas",
  unit: "FRASCO",
  brand: "Del Sur",
};

test.use({ userAgent: IPHONE, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

async function entrar(page: Page): Promise<void> {
  await page.context().addCookies([
    { name: "motoshop_token", value: "fake-jwt-for-e2e", domain: "localhost", path: "/" },
    { name: "motoshop_tenant", value: "masvital", domain: "localhost", path: "/" },
  ]);
  await page.addInitScript((enabledFeatures) => {
    window.localStorage.setItem(
      "motoshop_auth",
      JSON.stringify({
        state: {
          user: "admin",
          displayName: "ADMIN",
          role: "admin",
          isAuthenticated: true,
          currentTenant: "masvital",
          availableTenants: ["motoshop", "masvital"],
          enabledFeatures,
          allowedModules: null,
          returnUrl: null,
        },
        version: 0,
      }),
    );
  }, FEATURES);
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "no simulado" } }));
  await page.route("**/api/health/ready**", (route) => route.fulfill({ json: { ready: true } }));
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        username: "admin",
        display_name: "ADMIN",
        role: "admin",
        tenants_allowed: ["motoshop", "masvital"],
        current_tenant: "masvital",
        enabled_features: FEATURES,
        allowed_modules: null,
      },
    }),
  );
  await page.route("**/api/pos/products**", (route) => {
    const url = new URL(route.request().url());
    return /\/(catalog|by-code)$/.test(url.pathname)
      ? route.fulfill({ status: 404, json: {} })
      : route.fulfill({ json: [KOMBUCHA] });
  });
}

/** iPhone con muesca abierto desde el ícono: sin barras del navegador y con zonas seguras. */
async function comoAppInstalada(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(window.navigator, "standalone", { value: true });
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { bottom: 34 } } as never);
}

async function venderKombucha(page: Page): Promise<void> {
  await page.goto("/pos");
  const buscador = page.locator("#cart-product-search");
  await buscador.pressSequentially(KOMBUCHA.barcode, { delay: 5 });
  await buscador.press("Enter");
  await expect(page.getByRole("heading", { name: KOMBUCHA.name })).toBeVisible();
}

async function caja(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const medida = await locator.boundingBox();
  if (!medida) throw new Error("el elemento no está en pantalla");
  return medida;
}

test("la página enlaza un manifest que cubre todo el sitio, con el negocio activo", async ({ page }) => {
  await entrar(page);
  await page.goto("/pos");

  const enlace = page.locator('link[rel="manifest"]');
  await expect(enlace).toHaveCount(1);
  await expect(enlace).toHaveAttribute("href", "/app.webmanifest?negocio=masvital");

  // La primera carga lo pide con la cookie, antes de que corra la app.
  const respuesta = await page.request.get("/app.webmanifest");
  expect(respuesta.headers()["content-type"]).toContain("application/manifest+json");
  const manifest = await respuesta.json();
  expect(manifest).toMatchObject({ name: "MasVital", scope: "/", start_url: "/", display: "standalone" });
  for (const icono of manifest.icons) {
    expect((await page.request.get(icono.src)).headers()["content-type"]).toBe("image/png");
  }
});

test("sin sesión el manifest se sirve, no manda al login", async ({ page }) => {
  const respuesta = await page.request.get("/app.webmanifest", { maxRedirects: 0 });
  expect(respuesta.status()).toBe(200);
  expect(await respuesta.json()).toMatchObject({ scope: "/", name: "MotoShop + MasVital" });
});

test("en el navegador invita a instalar; cerrada, no insiste", async ({ page }) => {
  await entrar(page);
  await page.goto("/pos");
  const invitacion = page.getByRole("region", { name: "Instalar la app" });
  await invitacion.getByRole("button", { name: "Instalar" }).click();
  const guia = page.getByRole("dialog", { name: /Instalar en tu iPhone/ });
  await expect(guia.getByText("Agregar a Inicio")).toBeVisible();
  await guia.getByRole("button", { name: "Entendido" }).click();
  await expect(guia).toBeHidden();

  await invitacion.getByRole("button", { name: "Ahora no" }).click();
  await expect(invitacion).toBeHidden();
  await page.reload();
  await expect(page.locator("#cart-product-search")).toBeVisible();
  await expect(invitacion).toBeHidden();
});

test("instalada no invita y sus barras respetan la línea de inicio del iPhone", async ({ page }) => {
  await entrar(page);
  await comoAppInstalada(page);
  await venderKombucha(page);
  await expect(page.getByRole("region", { name: "Instalar la app" })).toBeHidden();

  const secciones = page.getByRole("navigation", { name: "Secciones principales" });
  const medidas = await caja(secciones);
  expect(medidas.y + medidas.height).toBeCloseTo(844, 0);
  const vender = await caja(secciones.getByRole("link", { name: "Punto de Venta" }));
  expect(vender.y + vender.height).toBeLessThanOrEqual(844 - 34);
});

for (const [width, height] of [[390, 844], [360, 640], [768, 1024]] as const) {
  test(`la barra de cobro y la de secciones no se tapan en ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await entrar(page);
    await venderKombucha(page);

    const cobro = page.getByRole("complementary", { name: /pago rápido/ });
    const secciones = page.getByRole("navigation", { name: "Secciones principales" });
    const barraCobro = await caja(cobro);
    expect(barraCobro.y + barraCobro.height).toBeLessThanOrEqual((await caja(secciones)).y + 1);
    await expect(cobro).toContainText("$ 22.015");
    // El botón del asistente tapaba los totales de la caja.
    await expect(page.getByRole("button", { name: "Abrir asistente flotante" })).toBeHidden();

    // Al final de la página, la última línea del resumen queda libre de las barras.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const iva = await caja(page.getByText("IVA discriminado:"));
    expect(iva.y + iva.height).toBeLessThanOrEqual(barraCobro.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test("el catálogo muestra el nombre completo, el código y las existencias", async ({ page }) => {
  await entrar(page);
  await page.goto("/pos");
  await page.getByRole("button", { name: "Abrir el catálogo de productos" }).click();
  const ventana = page.getByRole("dialog", { name: "Búsqueda de productos" });
  const nombre = ventana.getByTitle(KOMBUCHA.name);
  await expect(nombre).toBeVisible();
  expect(await nombre.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await expect(ventana.getByText("Quedan 6")).toBeVisible();
  expect(await caja(ventana)).toMatchObject({ x: 0, y: 0, width: 390, height: 844 });
});

test("las ventanas de la cabecera quedan por encima de las barras de abajo", async ({ page }) => {
  await entrar(page);
  await venderKombucha(page);
  await page.getByRole("button", { name: /En espera/ }).click();
  await expect(page.getByRole("dialog", { name: "Ventas en espera en otras cajas" })).toBeVisible();
  const arriba = await page.evaluate(() =>
    Boolean(document.elementFromPoint(195, 820)?.closest('nav[aria-label="Secciones principales"]')),
  );
  expect(arriba).toBe(false);
});
