/** Textos de la página Pipeline: qué pasó en cada carga, dicho sin jerga. */

export type FiltroCargas = "todas" | "novedades" | "fallidas";
export type EstadoCarga = "running" | "success" | "failed" | "interrumpida";

export interface TablaNueva {
  tabla: string;
  antes: number;
  ahora: number;
  nuevas: number;
}

export interface EnvioNube {
  estado: "success" | "failed";
  inicio: string;
  fin: string;
  detalle: string | null;
  error: string | null;
}

export interface CargaDatos {
  id: number;
  /** completa: relee todo SgHermes. captura: sólo busca ventas nuevas (MotoShop). */
  tipo: "completa" | "captura";
  inicio: string;
  fin: string | null;
  estado: EstadoCarga;
  duracion_segundos: number | null;
  error: string | null;
  tablas: TablaNueva[];
  /** null: no se pudo contar (falló, sigue en curso o es la primera). */
  facturas_nuevas: number | null;
  ultima_factura: string | null;
  envio: EnvioNube | null;
  /** Capturas seguidas iguales que se muestran juntas. */
  desde: string;
  veces: number;
}

export interface ActividadDia {
  dia: string;
  cargas: number;
  fallidas: number;
  facturas: number;
}

export interface ActividadPipeline {
  cargas: CargaDatos[];
  resumen: {
    ultima_carga: { inicio: string; fin: string | null; estado: EstadoCarga } | null;
    ultima_carga_exitosa: string | null;
    ultimo_envio: string | null;
    ultima_factura: string | null;
    por_dia: ActividadDia[];
  };
}

const NOMBRES: Record<string, string> = {
  silver_fact_ventas: "Facturas de venta",
  silver_fact_ventas_detalle: "Productos vendidos (renglones)",
  silver_fact_ventas_pagos: "Pagos de ventas",
  silver_fact_ventas_devoluciones: "Devoluciones",
  silver_fact_compras: "Facturas de compra",
  silver_fact_compras_detalle: "Productos comprados (renglones)",
  silver_fact_egresos: "Comprobantes de egreso",
  silver_fact_egresos_detalle: "Renglones de egresos",
  silver_fact_inventario: "Registros de inventario",
  silver_dim_producto: "Productos del catálogo",
  silver_dim_bodega: "Bodegas",
};

export function nombreTabla(tabla: string): string {
  return NOMBRES[tabla] ?? tabla;
}

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** "2026-12-21 19:27:18" o ISO; las horas ya vienen en hora de Colombia. */
function leer(valor: string): Date {
  return new Date(valor.length === 10 ? `${valor}T00:00:00` : valor.replace(" ", "T"));
}

export function soloDia(valor: string): string {
  const d = leer(valor);
  return `${d.getDate()} ${MESES[d.getMonth()]}`;
}

export function soloHora(valor: string): string {
  const d = leer(valor);
  const hora = d.getHours() % 12 || 12;
  return `${hora}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "a. m." : "p. m."}`;
}

/** Día y hora; sólo el día si el dato no trae hora. */
export function diaYHora(valor: string): string {
  return valor.length === 10 ? soloDia(valor) : `${soloDia(valor)}, ${soloHora(valor)}`;
}

export function esHoy(dia: string, ahora: Date = new Date()): boolean {
  return leer(dia).toDateString() === ahora.toDateString();
}

const plural = (n: number, uno: string, varios: string): string =>
  `${n.toLocaleString("es-CO")} ${Math.abs(n) === 1 ? uno : varios}`;

/** Lo que llegó en la carga, en una frase. */
export function resumenNuevo(carga: CargaDatos): string {
  if (carga.estado === "running") return "Todavía cargando";
  const renglones = carga.tablas.find((t) => t.tabla === "silver_fact_ventas_detalle")?.nuevas ?? 0;
  const partes: string[] = [];
  if (carga.facturas_nuevas) partes.push(plural(carga.facturas_nuevas, "factura", "facturas"));
  if (renglones) partes.push(plural(renglones, "producto vendido", "productos vendidos"));
  if (partes.length > 0) return partes.join(" · ");
  if (carga.tablas.length > 0) return "Sin ventas, pero cambiaron otros datos";
  if (carga.estado !== "success") return "No alcanzó a leer datos";
  return carga.facturas_nuevas === null ? "Sin conteo" : "Nada nuevo";
}

/** Cambios que no son ventas, para la segunda línea. */
export function otrosCambios(carga: CargaDatos): string {
  return carga.tablas
    .filter((t) => t.tabla !== "silver_fact_ventas" && t.tabla !== "silver_fact_ventas_detalle")
    .map((t) => `${nombreTabla(t.tabla)} ${conSigno(t.nuevas)}`)
    .join(" · ");
}

export function conSigno(n: number): string {
  return `${n > 0 ? "+" : ""}${n.toLocaleString("es-CO")}`;
}

export type TonoEnvio = "bien" | "mal" | "neutro";

export function textoEnvio(carga: CargaDatos): { texto: string; tono: TonoEnvio } {
  if (carga.envio?.estado === "success") return { texto: soloHora(carga.envio.fin), tono: "bien" };
  if (carga.envio) return { texto: `Falló a las ${soloHora(carga.envio.fin)}`, tono: "mal" };
  if (carga.estado === "running") return { texto: "Pendiente", tono: "neutro" };
  if (carga.estado !== "success") return { texto: "No se envió", tono: "mal" };
  // La captura rápida sólo sube cuando encontró ventas.
  if (carga.tipo === "captura" && !carga.facturas_nuevas) return { texto: "Nada que enviar", tono: "neutro" };
  return { texto: "Sin registro", tono: "neutro" };
}

export function duracion(segundos: number | null): string {
  if (segundos === null) return "";
  return segundos < 60 ? `${segundos} s` : `${Math.round(segundos / 60)} min`;
}
