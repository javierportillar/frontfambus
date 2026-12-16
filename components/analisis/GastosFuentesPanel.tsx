"use client";

/**
 * Análisis → Gastos: qué parte de los gastos del balance sale de los egresos
 * de SgHermes y qué parte de lo cargado a mano, mes a mes y por categoría.
 *
 * Cada (mes, categoría) usa una sola fuente, así nada se cuenta dos veces.
 * Las cuentas debitadas en los egresos deciden si algo es gasto (pagar a un
 * proveedor no lo es: ya está en el costo de la mercancía), salvo que el
 * tercero tenga regla propia: esa gana para todos sus egresos.
 */

import { useMemo, useState } from "react";
import { useSWRConfig } from "swr";
import { CATEGORIA_LABELS, type GastoCategoria } from "@/lib/api/hooks";
import {
  guardarReglaGasto,
  useGastosFuentes,
  type CuentaEgresos,
  type FuenteCategoria,
  type GastoCategoriaMes,
  type ReglaGasto,
  type TerceroEgresos,
} from "@/lib/api/gastosFuentes";
import {
  claveCuenta,
  cuentaEditable,
  cuentasDelMes,
  FUENTE_AYUDA,
  FUENTE_LABELS,
  mesInicial,
  tercerosDelMes,
  TIPO_LABELS,
  valorCuenta,
  valorTercero,
  type ValorCuenta,
} from "@/lib/gastos/fuentes";
import { mesCorto, mesLargo } from "@/lib/egresos/presentacion";
import { businessDateISO } from "@/lib/date/business";
import { formatMoneyFull } from "@/lib/format/currency";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";

const CATEGORIAS = Object.keys(CATEGORIA_LABELS) as GastoCategoria[];
const FUENTES: FuenteCategoria[] = ["auto", "sghermes", "manual"];
const MESES_VISIBLES = 6;

function rangoMeses(hoyISO: string): { desde: string; hasta: string } {
  const y = Number(hoyISO.slice(0, 4));
  const m = Number(hoyISO.slice(5, 7));
  const inicio = new Date(y, m - MESES_VISIBLES, 1);
  const desde = `${inicio.getFullYear()}-${String(inicio.getMonth() + 1).padStart(2, "0")}`;
  return { desde, hasta: hoyISO.slice(0, 7) };
}

const SELECT_CLS =
  "rounded-lg border border-border bg-surface px-2 py-1 text-xs text-text-primary outline-none focus:border-primary disabled:opacity-60";
const TACHADO_NO = "text-text-primary";
const TACHADO_SI = "text-text-muted line-through decoration-text-muted/50";

function SelectorFuente({
  fila,
  editable,
  ocupado,
  onCambiar,
}: {
  fila: GastoCategoriaMes;
  editable: boolean;
  ocupado: boolean;
  onCambiar: (valor: FuenteCategoria) => void;
}): JSX.Element {
  if (!editable) {
    return (
      <span className="text-text-secondary" title={FUENTE_AYUDA[fila.fuente]}>
        {FUENTE_LABELS[fila.fuente]}
      </span>
    );
  }
  return (
    <select
      aria-label={`Fuente de ${CATEGORIA_LABELS[fila.categoria]}`}
      value={fila.fuente}
      disabled={ocupado}
      title={FUENTE_AYUDA[fila.fuente]}
      onChange={(e) => onCambiar(e.target.value as FuenteCategoria)}
      className={SELECT_CLS}
    >
      {FUENTES.map((f) => (
        <option key={f} value={f}>{FUENTE_LABELS[f]}</option>
      ))}
    </select>
  );
}

function SelectorCuenta({
  cuenta,
  actual,
  editable,
  ocupado,
  onCambiar,
}: {
  cuenta: CuentaEgresos;
  actual: string;
  editable: boolean;
  ocupado: boolean;
  onCambiar: (valor: ValorCuenta) => void;
}): JSX.Element {
  const porClasificar = cuenta.tipo === "por_clasificar";
  if (!editable) {
    return (
      <span className={porClasificar ? "font-medium text-amber-800" : "text-text-secondary"}>
        {actual}
      </span>
    );
  }
  return (
    <select
      aria-label={`Cómo cuenta la cuenta ${cuenta.cuenta}`}
      value={valorCuenta(cuenta)}
      disabled={ocupado}
      onChange={(e) => onCambiar(e.target.value as ValorCuenta)}
      className={`${SELECT_CLS} w-full max-w-full sm:w-auto ${porClasificar ? "border-amber-400" : ""}`}
    >
      <option value="">
        {cuenta.regla === "usuario" ? "Volver al automático" : `Automático: ${actual}`}
      </option>
      {CATEGORIAS.map((cat) => (
        <option key={cat} value={cat}>Gasto · {CATEGORIA_LABELS[cat]}</option>
      ))}
      <option value="no_gasto">No es gasto</option>
    </select>
  );
}

function etiquetaRegla(valor: ValorCuenta): string {
  if (valor === "") return "Según la cuenta";
  return valor === "no_gasto" ? "No es gasto" : CATEGORIA_LABELS[valor];
}

function SelectorTercero({
  tercero,
  editable,
  ocupado,
  onCambiar,
}: {
  tercero: TerceroEgresos;
  editable: boolean;
  ocupado: boolean;
  onCambiar: (valor: ValorCuenta) => void;
}): JSX.Element {
  const valor = valorTercero(tercero);
  if (!editable) {
    return <span className="text-text-secondary">{etiquetaRegla(valor)}</span>;
  }
  return (
    <select
      aria-label={`Cómo cuentan los egresos de ${tercero.nombre || tercero.nit}`}
      value={valor}
      disabled={ocupado}
      onChange={(e) => onCambiar(e.target.value as ValorCuenta)}
      className={`${SELECT_CLS} w-full max-w-full sm:w-auto`}
    >
      <option value="">{valor === "" ? "Según la cuenta" : "Volver a según la cuenta"}</option>
      {CATEGORIAS.map((cat) => (
        <option key={cat} value={cat}>Gasto · {CATEGORIA_LABELS[cat]}</option>
      ))}
      <option value="no_gasto">No es gasto (mercancía u otro)</option>
    </select>
  );
}

export function GastosFuentesPanel({ canEdit }: { canEdit: boolean }): JSX.Element {
  const { desde, hasta } = useMemo(() => rangoMeses(businessDateISO()), []);
  const { data, error, isLoading } = useGastosFuentes(desde, hasta);
  const { mutate } = useSWRConfig();
  const [mesSel, setMesSel] = useState<string | null>(null);
  const [guardando, setGuardando] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState("");

  const meses = useMemo(() => data?.meses ?? [], [data]);
  const mes = mesSel ?? mesInicial(meses);
  const datosMes = meses.find((m) => m.mes === mes);
  const cuentas = useMemo(
    () => (data && mes ? cuentasDelMes(data.cuentas, mes) : []),
    [data, mes],
  );
  const terceros = useMemo(
    () => (data && mes ? tercerosDelMes(data.terceros, mes) : []),
    [data, mes],
  );
  const hayReglasDeTercero = terceros.some((t) => t.valor !== null);

  const guardar = async (regla: ReglaGasto, id: string) => {
    setGuardando(id);
    setErrorMsg("");
    try {
      await guardarReglaGasto(regla);
      await mutate(
        (key) => Array.isArray(key) && typeof key[1] === "string" &&
          (key[1].startsWith("/api/gastos") || key[1].startsWith("/api/metrics/analisis-balance")),
        undefined,
        { revalidate: true },
      );
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "No se pudo guardar");
    } finally {
      setGuardando(null);
    }
  };

  if (isLoading && !data) return <Skeleton className="h-64 rounded-xl" />;
  if (error) {
    return (
      <Card>
        <p className="py-6 text-center text-sm text-error">
          No se pudieron cargar los gastos de SgHermes.
        </p>
      </Card>
    );
  }
  if (!data) return <></>;

  const sinEgresos = data.cuentas.length === 0;

  return (
    <Card>
      <div className="space-y-4" data-testid="gastos-fuentes">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-2xl">
            <h3 className="text-sm font-semibold text-text-primary">Gastos desde SgHermes</h3>
            <p className="mt-1 text-xs text-text-muted">
              Los comprobantes de egreso de SgHermes entran solos al balance según la cuenta que
              debitan. Pagos a proveedores, traslados entre caja y banco, préstamos y retiros de los
              dueños <strong>no</strong> se restan: no son gasto o ya están en el costo de la
              mercancía. Cada categoría toma una sola fuente por mes, así nada se cuenta dos veces.
            </p>
          </div>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Mes">
            {meses.map((m) => (
              <button
                key={m.mes}
                type="button"
                onClick={() => setMesSel(m.mes)}
                aria-pressed={m.mes === mes}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                  m.mes === mes
                    ? "bg-surface-dark text-text-inverse"
                    : "bg-surface-alt text-text-secondary hover:text-text-primary"
                }`}
              >
                {mesCorto(m.mes)}
              </button>
            ))}
          </div>
        </div>

        {data.aviso && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {data.aviso}
          </p>
        )}
        {errorMsg && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            {errorMsg}
          </p>
        )}

        {sinEgresos && (
          <p className="text-xs text-text-muted">
            Todavía no hay egresos de SgHermes en estos meses. El balance usa los gastos cargados
            a mano.
          </p>
        )}

        {datosMes && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <caption className="pb-2 text-left text-xs font-medium text-text-secondary">
                Gastos de {mesLargo(datosMes.mes)}
              </caption>
              <thead>
                <tr className="border-b border-border text-text-muted">
                  <th className="py-1.5 text-left font-medium">Categoría y fuente</th>
                  <th className="px-2 text-right font-medium">SgHermes</th>
                  <th className="px-2 text-right font-medium">A mano</th>
                  <th className="hidden px-2 text-right font-medium sm:table-cell">En el balance</th>
                </tr>
              </thead>
              <tbody>
                {datosMes.categorias.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-4 text-center text-text-muted">
                      Sin gastos este mes.
                    </td>
                  </tr>
                )}
                {datosMes.categorias.map((c) => (
                  <tr key={c.categoria} className="border-b border-border/60 align-top">
                    <td className="py-1.5 text-text-primary">
                      {CATEGORIA_LABELS[c.categoria]}
                      <div className="mt-1">
                        <SelectorFuente
                          fila={c}
                          editable={canEdit}
                          ocupado={guardando !== null}
                          onCambiar={(valor) => void guardar(
                            { tipo: "categoria", clave: c.categoria, valor: valor === "auto" ? null : valor },
                            `cat-${c.categoria}`,
                          )}
                        />
                      </div>
                    </td>
                    <td className={`px-2 text-right tabular-nums ${c.usa === "sghermes" ? TACHADO_NO : TACHADO_SI}`}>
                      {c.sghermes > 0 ? formatMoneyFull(c.sghermes) : "—"}
                    </td>
                    <td className={`px-2 text-right tabular-nums ${c.usa === "manual" ? TACHADO_NO : TACHADO_SI}`}>
                      {c.manual > 0 ? formatMoneyFull(c.manual) : "—"}
                    </td>
                    <td className="hidden px-2 text-right font-semibold tabular-nums text-text-primary sm:table-cell">
                      {formatMoneyFull(c.monto)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className="py-2 font-semibold text-text-primary">
                    Total del mes
                    <span className="block tabular-nums sm:hidden">{formatMoneyFull(datosMes.total)}</span>
                  </td>
                  <td className="px-2 text-right tabular-nums text-text-secondary">
                    {formatMoneyFull(datosMes.total_sghermes)}
                  </td>
                  <td className="px-2 text-right tabular-nums text-text-secondary">
                    {formatMoneyFull(datosMes.total_manual)}
                  </td>
                  <td className="hidden px-2 text-right font-semibold tabular-nums text-text-primary sm:table-cell">
                    {formatMoneyFull(datosMes.total)}
                  </td>
                </tr>
              </tfoot>
            </table>
            <p className="mt-1 text-[11px] text-text-muted">
              Lo tachado no se suma: esa categoría toma la otra fuente este mes.
            </p>
          </div>
        )}

        {datosMes && datosMes.por_clasificar > 0 && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Hay <strong>{formatMoneyFull(datosMes.por_clasificar)}</strong> en egresos de este mes
            sin clasificar: no se cuentan en el balance hasta que les asignes una categoría abajo,
            por cuenta o por tercero.
          </p>
        )}
        {datosMes && datosMes.no_gasto > 0 && (
          <p className="text-xs text-text-muted">
            Además salieron {formatMoneyFull(datosMes.no_gasto)} que no son gasto (proveedores,
            traslados, préstamos o retiros): no se restan del margen.
          </p>
        )}

        {cuentas.length > 0 && mes && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <caption className="pb-2 text-left text-xs font-medium text-text-secondary">
                Cuentas de los egresos de {mesLargo(mes)}
              </caption>
              <thead>
                <tr className="border-b border-border text-text-muted">
                  <th className="py-1.5 text-left font-medium">Cuenta y cómo cuenta</th>
                  <th className="hidden px-2 text-right font-medium sm:table-cell">Egresos</th>
                  <th className="px-2 text-right font-medium">Monto</th>
                </tr>
              </thead>
              <tbody>
                {cuentas.map((c) => {
                  const actual = c.tipo === "gasto" && c.categoria
                    ? CATEGORIA_LABELS[c.categoria]
                    : TIPO_LABELS[c.tipo];
                  return (
                    <tr key={claveCuenta(c) || "sin-cuenta"} className="border-b border-border/60 align-top">
                      <td className="py-1.5">
                        <span className="font-mono text-text-secondary">{c.cuenta || "—"}</span>{" "}
                        <span className="text-text-primary">{c.nombre || "Sin detalle contable"}</span>
                        <div className="mt-1">
                          <SelectorCuenta
                            cuenta={c}
                            actual={actual}
                            editable={canEdit && cuentaEditable(c)}
                            ocupado={guardando !== null}
                            onCambiar={(valor) => void guardar(
                              { tipo: "cuenta", clave: c.cuenta, valor: valor === "" ? null : valor },
                              `cuenta-${c.cuenta}`,
                            )}
                          />
                          {c.tipo !== "gasto" && c.motivo && (
                            <p className="mt-0.5 text-[11px] text-text-muted">{c.motivo}</p>
                          )}
                        </div>
                      </td>
                      <td className="hidden px-2 text-right tabular-nums text-text-secondary sm:table-cell">
                        {c.documentos}
                      </td>
                      <td className="px-2 text-right tabular-nums text-text-primary">
                        {formatMoneyFull(c.monto_mes)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {hayReglasDeTercero && (
              <p className="mt-1 text-[11px] text-text-muted">
                Los egresos de terceros con regla propia no se suman aquí: cuentan según su tercero.
              </p>
            )}
          </div>
        )}

        {terceros.length > 0 && mes && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <caption className="pb-2 text-left text-xs font-medium text-text-secondary">
                Terceros de los egresos de {mesLargo(mes)}
                <span className="mt-0.5 block font-normal text-text-muted">
                  Una regla por tercero gana sobre la cuenta en todos sus egresos. Sirve para
                  pedidos de mercancía registrados como gasto y para egresos que salen y entran a
                  la misma caja.
                </span>
              </caption>
              <thead>
                <tr className="border-b border-border text-text-muted">
                  <th className="py-1.5 text-left font-medium">Tercero y cómo cuenta</th>
                  <th className="px-2 text-right font-medium">Monto</th>
                </tr>
              </thead>
              <tbody>
                {terceros.map((t) => (
                  <tr key={t.nit} className="border-b border-border/60 align-top">
                    <td className="py-1.5">
                      <span className="text-text-primary">{t.nombre || "Sin nombre"}</span>{" "}
                      <span className="font-mono text-[11px] text-text-muted">{t.nit}</span>
                      <div className="mt-1">
                        <SelectorTercero
                          tercero={t}
                          editable={canEdit}
                          ocupado={guardando !== null}
                          onCambiar={(valor) => void guardar(
                            { tipo: "tercero", clave: t.nit, valor: valor === "" ? null : valor },
                            `tercero-${t.nit}`,
                          )}
                        />
                        {t.pendiente_mes > 0 && (
                          <p className="mt-0.5 text-[11px] font-medium text-amber-800">
                            {formatMoneyFull(t.pendiente_mes)} por clasificar
                          </p>
                        )}
                      </div>
                    </td>
                    <td className="px-2 text-right tabular-nums text-text-primary">
                      {formatMoneyFull(t.monto_mes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}
