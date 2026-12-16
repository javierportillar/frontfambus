import { describe, expect, it } from "vitest";
import {
  ponerTablaEnEventoCopiar,
  tablaComoHTML,
  tablaComoTSV,
  tablaFacturas,
  type FacturaParaExcel,
} from "./facturasExcel";

function factura(extra: Partial<FacturaParaExcel>): FacturaParaExcel {
  return {
    hora: "08:39",
    prefijo: "FVP",
    num_documento: "7758",
    cliente: "CONSUMIDOR FINAL",
    cod_formapago: "01",
    nombre_formapago: "Efectivo",
    total: 96000,
    ganancia: 34608,
    items: new Array(5).fill(null) as FacturaParaExcel["items"],
    ...extra,
  };
}

// Las dos primeras facturas de la captura de MasVital (pago mixto) y una en efectivo.
const FACTURAS: FacturaParaExcel[] = [
  factura({
    hora: "17:46", num_documento: "7764", total: 32000, ganancia: 3458,
    items: new Array(1).fill(null) as FacturaParaExcel["items"],
  }),
  factura({
    hora: "09:29", num_documento: "7759", total: 120100, ganancia: 36206,
    cod_formapago: "SIN_COD", nombre_formapago: "Mixto",
    pagos: [
      { cod_formapago: "05", nombre_formapago: "Consignación", valor: 40000 },
      { cod_formapago: "01", nombre_formapago: "Efectivo", valor: 80100 },
    ],
  }),
];

describe("tablaFacturas", () => {
  it("pone la hora primero, luego la factura y una columna por forma de pago", () => {
    const tabla = tablaFacturas(FACTURAS, { conGanancia: true });
    expect(tabla.encabezados).toEqual([
      "Hora", "Factura", "Cliente", "Forma de pago", "Efectivo", "Consignación", "Ganancia", "Total", "Ítems",
    ]);
    expect(tabla.filas).toEqual([
      ["5:46 p. m.", "FVP-7764", "CONSUMIDOR FINAL", "Efectivo", 32000, "", 3458, 32000, 1],
      ["9:29 a. m.", "FVP-7759", "CONSUMIDOR FINAL", "Consignación + Efectivo", 80100, 40000, 36206, 120100, 5],
    ]);
  });

  it("sin permiso de margen no incluye la ganancia", () => {
    const tabla = tablaFacturas(FACTURAS, { conGanancia: false });
    expect(tabla.encabezados).not.toContain("Ganancia");
    expect(tabla.filas[0]).toHaveLength(tabla.encabezados.length);
  });

  it("factura sin prefijo usa sólo el número", () => {
    const tabla = tablaFacturas([factura({ prefijo: null })], { conGanancia: false });
    expect(tabla.filas[0]?.[1]).toBe("7758");
  });
});

describe("formatos del portapapeles", () => {
  const tabla = tablaFacturas(FACTURAS, { conGanancia: false });

  it("TSV: una línea por fila separada por tabulaciones", () => {
    const lineas = tablaComoTSV(tabla).split("\r\n");
    expect(lineas).toHaveLength(3);
    expect(lineas[0]).toBe("Hora\tFactura\tCliente\tForma de pago\tEfectivo\tConsignación\tTotal\tÍtems");
    expect(lineas[1]).toBe("5:46 p. m.\tFVP-7764\tCONSUMIDOR FINAL\tEfectivo\t32000\t\t32000\t1");
  });

  it("TSV: los tabuladores y saltos dentro de un texto no rompen las columnas", () => {
    const rara = tablaFacturas([factura({ cliente: "ANA\tPÉREZ\nLÓPEZ" })], { conGanancia: false });
    expect(tablaComoTSV(rara).split("\r\n")[1]?.split("\t")[2]).toBe("ANA PÉREZ LÓPEZ");
  });

  it("HTML: tabla con encabezados, textos escapados y números como números", () => {
    const html = tablaComoHTML(tablaFacturas([factura({ cliente: "A&B <SAS>" })], { conGanancia: false }));
    expect(html.startsWith("<table><thead><tr><th>Hora</th><th>Factura</th>")).toBe(true);
    expect(html).toContain(">A&amp;B &lt;SAS&gt;</td>");
    expect(html).toContain("<td>96000</td>");
    expect(html).toContain(`<td style='mso-number-format:"\\@"'>8:39 a. m.</td>`);
  });

  it("el evento de copiar recibe la tabla en HTML y en texto", () => {
    const datos = new Map<string, string>();
    const transferencia = { setData: (tipo: string, valor: string) => void datos.set(tipo, valor) } as DataTransfer;
    ponerTablaEnEventoCopiar(transferencia, tabla);
    expect(datos.get("text/plain")).toBe(tablaComoTSV(tabla));
    expect(datos.get("text/html")).toBe(tablaComoHTML(tabla));
  });
});
