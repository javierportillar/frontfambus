/**
 * Facturas del día como tabla para pegar en Excel (o Google Sheets).
 *
 * Las tarjetas de la lista son texto suelto: al copiarlas, Excel mete todo en
 * una sola columna. Aquí se arma la misma información como filas y columnas
 * y se pone en el portapapeles en dos formatos: tabla HTML (Excel la pega en
 * celdas) y texto separado por tabulaciones (lo que entienden los demás).
 *
 * Los importes van como números enteros sin "$" ni puntos de miles, para que
 * Excel los pueda sumar sin importar la configuración regional.
 */

import type { DayInvoice } from "@/lib/api/hooks";
import { collectInvoiceFormasPago } from "@/lib/erp/bankPresentation";
import { formatoHora12 } from "@/lib/format/hora";

export type FacturaParaExcel = Pick<
  DayInvoice,
  "hora" | "prefijo" | "num_documento" | "cliente" | "cod_formapago" | "nombre_formapago"
  | "pagos" | "total" | "ganancia" | "items"
>;

export type CeldaExcel = string | number;

export interface TablaExcel {
  encabezados: string[];
  filas: CeldaExcel[][];
}

function entero(valor: number | null | undefined): number | "" {
  return typeof valor === "number" && Number.isFinite(valor) ? Math.round(valor) : "";
}

function numeroFactura(f: FacturaParaExcel): string {
  return f.prefijo ? `${f.prefijo}-${f.num_documento}` : f.num_documento;
}

/** Lo pagado por cada forma de pago (pagos mixtos o la forma única de cabecera). */
function montosPorForma(f: FacturaParaExcel): Map<string, number> {
  const montos = new Map<string, number>();
  if (f.pagos && f.pagos.length > 0) {
    for (const p of f.pagos) {
      montos.set(p.cod_formapago, (montos.get(p.cod_formapago) ?? 0) + p.valor);
    }
  } else {
    montos.set(f.cod_formapago, f.total);
  }
  return montos;
}

function nombresFormaPago(f: FacturaParaExcel): string {
  if (f.pagos && f.pagos.length > 0) {
    return f.pagos.map((p) => p.nombre_formapago || p.cod_formapago).join(" + ");
  }
  return f.nombre_formapago || f.cod_formapago;
}

/**
 * Una fila por factura, en el orden recibido: Hora, Factura, Cliente, Forma
 * de pago, una columna con el monto de cada forma de pago presente, Ganancia
 * (sólo si el usuario puede ver el margen), Total e Ítems.
 */
export function tablaFacturas(
  facturas: readonly FacturaParaExcel[],
  { conGanancia }: { conGanancia: boolean },
): TablaExcel {
  const formas = collectInvoiceFormasPago([...facturas]);
  const encabezados = [
    "Hora",
    "Factura",
    "Cliente",
    "Forma de pago",
    ...formas.map((f) => f.nombre_formapago),
    ...(conGanancia ? ["Ganancia"] : []),
    "Total",
    "Ítems",
  ];
  const filas = facturas.map((f) => {
    const montos = montosPorForma(f);
    return [
      formatoHora12(f.hora),
      numeroFactura(f),
      f.cliente,
      nombresFormaPago(f),
      ...formas.map((forma) => entero(montos.get(forma.cod_formapago))),
      ...(conGanancia ? [entero(f.ganancia)] : []),
      entero(f.total),
      f.items.length,
    ];
  });
  return { encabezados, filas };
}

function celdaTexto(valor: CeldaExcel): string {
  return String(valor).replace(/[\t\r\n]+/g, " ").trim();
}

/** Texto separado por tabulaciones: una línea por fila, con encabezados. */
export function tablaComoTSV(tabla: TablaExcel): string {
  return [tabla.encabezados, ...tabla.filas]
    .map((fila) => fila.map(celdaTexto).join("\t"))
    .join("\r\n");
}

function escaparHTML(texto: string): string {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Tabla HTML para el portapapeles. Los textos llevan formato de texto de
 * Excel (`mso-number-format:"\@"`) para que no convierta la hora ni el número
 * de factura en otra cosa.
 */
export function tablaComoHTML(tabla: TablaExcel): string {
  const th = tabla.encabezados.map((h) => `<th>${escaparHTML(h)}</th>`).join("");
  const filas = tabla.filas
    .map((fila) => {
      const celdas = fila
        .map((valor) =>
          typeof valor === "number"
            ? `<td>${valor}</td>`
            : `<td style='mso-number-format:"\\@"'>${escaparHTML(celdaTexto(valor))}</td>`,
        )
        .join("");
      return `<tr>${celdas}</tr>`;
    })
    .join("");
  return `<table><thead><tr>${th}</tr></thead><tbody>${filas}</tbody></table>`;
}

/** Escribe la tabla en un evento de copiar (Ctrl+C sobre la selección). */
export function ponerTablaEnEventoCopiar(datos: DataTransfer, tabla: TablaExcel): void {
  datos.setData("text/plain", tablaComoTSV(tabla));
  datos.setData("text/html", tablaComoHTML(tabla));
}

/**
 * Copia la tabla desde un botón. Usa el comando de copiar del navegador
 * porque también funciona sin HTTPS (los nodos de la red local) y permite
 * poner HTML y texto a la vez; si no está disponible, copia sólo el texto.
 */
export async function copiarTablaAlPortapapeles(tabla: TablaExcel): Promise<boolean> {
  let copiado = false;
  const alCopiar = (evento: ClipboardEvent): void => {
    if (!evento.clipboardData) return;
    ponerTablaEnEventoCopiar(evento.clipboardData, tabla);
    evento.preventDefault();
    copiado = true;
  };
  document.addEventListener("copy", alCopiar);
  try {
    document.execCommand("copy");
  } catch {
    // Navegador sin execCommand: se intenta abajo con la API moderna.
  } finally {
    document.removeEventListener("copy", alCopiar);
  }
  if (copiado) return true;
  try {
    await navigator.clipboard.writeText(tablaComoTSV(tabla));
    return true;
  } catch {
    return false;
  }
}
