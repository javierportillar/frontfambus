import { test, expect, type Page } from "@playwright/test";

/** Pipeline: una fila por carga, con lo que llegó nuevo y la hora de envío. */

const carga = (id: number, cambios: Record<string, unknown> = {}) => ({
  id,
  tipo: "completa",
  inicio: "2026-12-21T19:00:05",
  fin: "2026-12-21T19:06:07",
  estado: "success",
  duracion_segundos: 362,
  error: null,
  tablas: [],
  facturas_nuevas: 0,
  ultima_factura: "2026-12-21 18:56:24",
  envio: null,
  desde: "2026-12-21T19:00:05",
  veces: 1,
  ...cambios,
});

const CON_VENTAS = carga(11392, {
  facturas_nuevas: 6,
  tablas: [
    { tabla: "silver_fact_ventas", antes: 5175, ahora: 5181, nuevas: 6 },
    { tabla: "silver_fact_ventas_detalle", antes: 11317, ahora: 11331, nuevas: 14 },
  ],
  envio: { estado: "success", inicio: "2026-12-21T19:06:08", fin: "2026-12-21T19:07:30", detalle: "masvital_metrics.duckdb (5.5 MB)", error: null },
});
const FALLIDA = carga(11380, {
  estado: "failed",
  facturas_nuevas: null,
  ultima_factura: null,
  error: "Upload a R2 falló",
  inicio: "2026-12-21T18:00:05",
  desde: "2026-12-21T18:00:05",
  fin: "2026-12-21T18:05:00",
});
const RESUMEN = {
  ultima_carga: { inicio: "2026-12-21T19:00:05", fin: "2026-12-21T19:06:07", estado: "success" },
  ultima_carga_exitosa: "2026-12-21T19:06:07",
  ultimo_envio: "2026-12-21T19:07:30",
  ultima_factura: "2026-12-21 18:56:24",
  por_dia: [{ dia: "2026-12-21", cargas: 32, fallidas: 1, facturas: 42 }],
};

async function entrar(page: Page): Promise<string[]> {
  const pedidos: string[] = [];
  await page.context().addCookies([
    { name: "motoshop_token", value: "fake-jwt-for-e2e", domain: "localhost", path: "/" },
    { name: "motoshop_tenant", value: "masvital", domain: "localhost", path: "/" },
  ]);
  const sesion = { role: "gerente", currentTenant: "masvital", features: ["pipeline-observability"] };
  await page.addInitScript((s) => {
    window.localStorage.setItem(
      "motoshop_auth",
      JSON.stringify({
        state: {
          user: "usuario", role: s.role, isAuthenticated: true, currentTenant: s.currentTenant,
          availableTenants: [s.currentTenant], enabledFeatures: s.features, allowedModules: null, returnUrl: null,
        },
        version: 0,
      }),
    );
  }, sesion);
  await page.route("**/api/auth/me", (r) =>
    r.fulfill({
      json: {
        username: "usuario", role: sesion.role, tenants_allowed: ["masvital"], current_tenant: "masvital",
        enabled_features: sesion.features, allowed_modules: null,
      },
    }),
  );
  await page.route("**/api/auth/refresh", (r) => r.fulfill({ status: 204 }));
  await page.route("**/api/admin/pipeline/runs/**", (r) => r.fulfill({ json: { ...CON_VENTAS, steps: [] } }));
  await page.route("**/api/admin/pipeline/actividad**", (r) => {
    const filtro = new URL(r.request().url()).searchParams.get("filtro") ?? "";
    pedidos.push(filtro);
    const cargas = filtro === "fallidas" ? [FALLIDA] : [CON_VENTAS, FALLIDA];
    return r.fulfill({ json: { cargas, resumen: RESUMEN } });
  });
  return pedidos;
}

test("cada carga dice qué llegó y a qué hora se envió", async ({ page }) => {
  const pedidos = await entrar(page);
  await page.goto("/admin/pipeline");

  const fila = page.getByRole("row", { name: /6 facturas/ });
  await expect(fila).toContainText("21 dic, 7:00 p. m. – 7:06 p. m.");
  await expect(fila).toContainText("Terminó bien");
  await expect(fila).toContainText("14 productos vendidos");
  await expect(fila).toContainText("7:07 p. m.");

  await fila.getByRole("button", { name: "Detalle" }).click();
  const detalle = page.getByRole("dialog");
  await expect(detalle.getByRole("row", { name: /Facturas de venta/ })).toContainText("+6");
  await expect(detalle).toContainText("masvital_metrics.duckdb");
  await page.keyboard.press("Escape");
  await expect(detalle).toBeHidden();

  await page.getByRole("button", { name: "Fallidas" }).click();
  await expect(page.getByRole("row", { name: /6 facturas/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Detalle" }).click();
  await expect(page.getByRole("dialog")).toContainText("Upload a R2 falló");
  expect(pedidos).toContain("fallidas");
});
