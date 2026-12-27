import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hrefManifest, iconoApp, manifestDeApp } from "./manifest";
import { detectarTelefono } from "./instalacion";

describe("manifest de la app instalada", () => {
  it.each([null, "motoshop", "masvital"])("cubre todo el sitio y sin barras (%s)", (slug) => {
    const manifest = manifestDeApp(slug);
    // Sin scope "/", iPhone abre las demás páginas en su navegador con la "X".
    expect(manifest).toMatchObject({ id: "/", start_url: "/", scope: "/", display: "standalone" });
  });

  it("lleva el nombre del negocio, y uno neutro si no lo conoce", () => {
    expect(manifestDeApp("masvital")).toMatchObject({ name: "MasVital", short_name: "MasVital" });
    expect(manifestDeApp("motoshop")).toMatchObject({ name: "MotoShop" });
    expect(manifestDeApp("otro")).toMatchObject({ name: "MotoShop + MasVital" });
    expect(hrefManifest("otro")).toBe("/app.webmanifest");
  });

  it.each([null, "motoshop", "masvital"])("todos los íconos existen (%s)", (slug) => {
    const iconos = manifestDeApp(slug).icons as { src: string }[];
    for (const ruta of [...iconos.map((i) => i.src), iconoApp(slug)]) {
      expect(existsSync(join(process.cwd(), "public", ruta)), ruta).toBe(true);
    }
  });
});

describe("detectarTelefono", () => {
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15", 5, "ios"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", 5, "ios"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", 0, "otro"],
    ["Mozilla/5.0 (Linux; Android 15; SM-A556E) AppleWebKit/537.36 Chrome/140 Mobile", 5, "android"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140", 10, "otro"],
  ])("%s con %i puntos táctiles es %s", (agente, puntos, esperado) => {
    expect(detectarTelefono(agente, puntos)).toBe(esperado);
  });
});
