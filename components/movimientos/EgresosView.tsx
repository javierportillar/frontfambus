"use client";

// Movimientos → Egresos: comprobantes de egreso de SgHermes (S02 / CE), el
// documento de Movimientos → Caja y Bancos → Comprobante de egreso (Ctrl+J).
// Lectura sola: hoy y los dos días anteriores salen de la PC del negocio; lo
// más viejo, del respaldo de la nube. Ver lib/api/egresos.ts.

import { Fragment, useMemo, useState } from "react";
import {
  Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import {
  useEgresos,
  useEgresosResumen,
  type Egreso,
  type EgresosResumen,
} from "@/lib/api/egresos";
import {
  FUENTE_LABEL,
  ORIGEN_LABEL,
  importe,
  mesActual,
  mesCorto,
  mesLargo,
  rangoDelMes,
  rangoDoceMeses,
} from "@/lib/egresos/presentacion";
import { formatMoneyFull } from "@/lib/format/currency";
import { formatoHora12 } from "@/lib/format/hora";
import { Card } from "@/components/ui/Card";
import { Stat } from "@/components/ui/Stat";
import { Skeleton } from "@/components/ui/Skeleton";

const COLOR_BARRA = "#A12E21";
const COLOR_BARRA_SUAVE = "#E8B4AD";

function mensajeDeError(error: Error): string {
  if (error.message.includes(" 403 ")) {
    return "No tienes permiso para ver los comprobantes de egreso (hace falta Caja y bancos, con rol admin o gerente).";
  }
  if (error.message.includes(" 503 ")) {
    return "La PC del negocio no está respondiendo y el respaldo no se pudo leer. Reintenta en unos minutos.";
  }
  return "No se pudieron cargar los comprobantes de egreso.";
}

export function EgresosView(): JSX.Element {
  const [mes, setMes] = useState<string>(mesActual());
  const rango = useMemo(() => rangoDelMes(mes), [mes]);
  const doce = useMemo(() => rangoDoceMeses(), []);
  const lista = useEgresos(rango.desde, rango.hasta);
  const historico = useEgresosResumen(doce.desde, doce.hasta);

  const aviso = lista.data?.aviso ?? historico.data?.aviso ?? null;

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <p className="text-xs text-text-muted">
          Comprobantes de egreso de SgHermes: pagos a proveedores, gastos y retiros de caja o banco.
        </p>
        <label className="text-xs font-semibold uppercase tracking-[0.16em] text-text-muted">
          Mes a revisar
          <input
            type="month"
            value={mes}
            max={mesActual()}
            onChange={(e) => e.target.value && setMes(e.target.value)}
            className="mt-1 block rounded-xl border border-border bg-surface px-3 py-2 text-sm font-normal normal-case tracking-normal"
          />
        </label>
      </div>

      {aviso && (
        <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {aviso}
        </div>
      )}

      {lista.error && !lista.data ? (
        <Card>
          <p role="alert" className="py-8 text-center text-sm text-text-secondary">
            {mensajeDeError(lista.error)}
          </p>
        </Card>
      ) : !lista.data ? (
        <Card><Skeleton className="h-64 rounded-lg" /></Card>
      ) : (
        <Indicadores resumen={lista.data.resumen} mes={mes} />
      )}

      <HistoricoCard
        resumen={historico.data}
        cargando={historico.isLoading}
        error={historico.error}
        mesSeleccionado={mes}
        onElegirMes={setMes}
      />

      {lista.data && (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <PorTipoCard resumen={lista.data.resumen} />
            <OrigenYTerceroCard resumen={lista.data.resumen} />
          </div>
          <ComprobantesCard
            egresos={lista.data.egresos}
            mes={mes}
            truncado={lista.data.truncado}
            totalDocumentos={lista.data.total_documentos}
          />
          <p className="text-[0.65rem] text-text-muted">
            Datos {FUENTE_LABEL[lista.data.fuente] ?? lista.data.fuente}. Los anulados se listan pero no suman.
          </p>
        </>
      )}
    </div>
  );
}

function Indicadores({ resumen, mes }: { resumen: EgresosResumen; mes: string }): JSX.Element {
  const { totales } = resumen;
  const principal = resumen.por_grupo[0];
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <Card>
        <Stat label="Total egresado" value={formatMoneyFull(importe(totales.total))} subtitle={mesLargo(mes)} />
      </Card>
      <Card>
        <Stat
          label="Comprobantes"
          value={totales.documentos.toLocaleString("es-CO")}
          subtitle={totales.anulados > 0 ? `+ ${totales.anulados} anulado${totales.anulados === 1 ? "" : "s"}` : "vigentes"}
        />
      </Card>
      <Card>
        <Stat label="Promedio" value={formatMoneyFull(importe(totales.promedio))} subtitle="por comprobante" />
      </Card>
      <Card>
        <Stat
          label="Tipo principal"
          value={principal ? principal.nombre : "—"}
          subtitle={principal ? formatMoneyFull(importe(principal.total)) : "sin egresos en el mes"}
        />
      </Card>
    </div>
  );
}

function HistoricoCard({
  resumen,
  cargando,
  error,
  mesSeleccionado,
  onElegirMes,
}: {
  resumen: EgresosResumen | undefined;
  cargando: boolean;
  error: Error | undefined;
  mesSeleccionado: string;
  onElegirMes: (mes: string) => void;
}): JSX.Element {
  const datos = (resumen?.por_mes ?? []).map((m) => ({
    mes: m.mes,
    etiqueta: mesCorto(m.mes),
    total: importe(m.total),
    documentos: m.documentos,
    anulados: m.anulados,
  }));

  return (
    <Card
      header={
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-semibold text-text-primary">Egresos por mes — últimos 12 meses</h2>
          <span className="hidden text-xs text-text-muted sm:inline">click en un mes → detalle</span>
        </div>
      }
    >
      {error && !resumen ? (
        <p className="py-8 text-center text-sm text-text-secondary">{mensajeDeError(error)}</p>
      ) : cargando && !resumen ? (
        <Skeleton className="h-64 rounded-lg" />
      ) : (
        <>
          <div className="h-64" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={datos} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" vertical={false} />
                <XAxis dataKey="etiqueta" tick={{ fontSize: 10 }} stroke="#a3a3a3" interval="preserveStartEnd" minTickGap={6} />
                <YAxis
                  tick={{ fontSize: 10 }}
                  stroke="#a3a3a3"
                  width={52}
                  tickFormatter={(v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}k`)}
                />
                <Tooltip
                  cursor={{ fill: "rgba(0,0,0,0.04)" }}
                  formatter={(v, _name, item) => {
                    const p = item?.payload as { documentos: number; anulados: number } | undefined;
                    const docs = p ? ` · ${p.documentos} comprobante${p.documentos === 1 ? "" : "s"}` : "";
                    return [`${formatMoneyFull(Number(v))}${docs}`, "Egresado"];
                  }}
                  contentStyle={{ borderRadius: "8px", fontSize: "12px" }}
                />
                <Bar
                  dataKey="total"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={36}
                  isAnimationActive={false}
                  cursor="pointer"
                  onClick={(item: unknown) => {
                    const elegido = (item as { payload?: { mes?: string } } | null)?.payload?.mes;
                    if (elegido) onElegirMes(elegido);
                  }}
                >
                  {datos.map((d) => (
                    <Cell key={d.mes} fill={d.mes === mesSeleccionado ? COLOR_BARRA : COLOR_BARRA_SUAVE} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <table className="mt-3 w-full text-xs">
            <caption className="sr-only">Egresos por mes, últimos 12 meses</caption>
            <thead>
              <tr className="text-left text-text-muted">
                <th scope="col" className="py-1 font-medium">Mes</th>
                <th scope="col" className="py-1 text-right font-medium">Comprobantes</th>
                <th scope="col" className="py-1 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {[...datos].reverse().filter((d) => d.documentos > 0 || d.anulados > 0 || d.mes === mesSeleccionado).map((d) => (
                <tr key={d.mes} className="border-t border-border">
                  <td className="py-1">
                    <button
                      type="button"
                      onClick={() => onElegirMes(d.mes)}
                      className={`hover:underline ${d.mes === mesSeleccionado ? "font-semibold text-primary" : "text-text-primary"}`}
                    >
                      {mesLargo(d.mes)}
                    </button>
                  </td>
                  <td className="py-1 text-right tabular-nums">
                    {d.documentos}
                    {d.anulados > 0 && <span className="text-text-muted"> (+{d.anulados} anul.)</span>}
                  </td>
                  <td className="py-1 text-right tabular-nums">{formatMoneyFull(d.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Card>
  );
}

function BarraFila({
  titulo,
  subtitulo,
  valor,
  max,
}: {
  titulo: string;
  subtitulo: string;
  valor: number;
  max: number;
}): JSX.Element {
  const ancho = max > 0 ? Math.max(2, (valor / max) * 100) : 0;
  return (
    <li className="rounded-lg border border-border bg-surface px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-text-primary">{titulo}</div>
          <div className="text-[0.65rem] text-text-muted">{subtitulo}</div>
        </div>
        <div className="shrink-0 text-sm font-semibold tabular-nums">{formatMoneyFull(valor)}</div>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-alt">
        <div className="h-full rounded-full" style={{ width: `${ancho}%`, background: COLOR_BARRA }} />
      </div>
    </li>
  );
}

function PorTipoCard({ resumen }: { resumen: EgresosResumen }): JSX.Element {
  const max = importe(resumen.por_grupo[0]?.total);
  const maxCuenta = importe(resumen.por_cuenta[0]?.total);
  return (
    <Card
      header={
        <div>
          <h2 className="font-semibold text-text-primary">¿En qué se gastó?</h2>
          <p className="text-xs text-text-muted">Por tipo (grupo del PUC) y por cuenta contable debitada</p>
        </div>
      }
    >
      {resumen.por_grupo.length === 0 ? (
        <p className="py-6 text-center text-sm text-text-muted">Sin egresos en el mes.</p>
      ) : (
        <div className="space-y-4">
          <ul aria-label="Egresos por tipo" className="space-y-1.5">
            {resumen.por_grupo.map((g) => (
              <BarraFila
                key={g.grupo || "sin"}
                titulo={g.nombre}
                subtitulo={`${g.grupo ? `Grupo ${g.grupo} · ` : ""}${g.documentos} comprobante${g.documentos === 1 ? "" : "s"}`}
                valor={importe(g.total)}
                max={max}
              />
            ))}
          </ul>
          <div>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-text-muted">Cuentas</h3>
            <ul aria-label="Egresos por cuenta" className="space-y-1.5">
              {resumen.por_cuenta.slice(0, 10).map((c) => (
                <BarraFila
                  key={c.cuenta || "sin"}
                  titulo={c.nombre || c.cuenta || "Sin detalle contable"}
                  subtitulo={`${c.cuenta ? `${c.cuenta} · ` : ""}${c.documentos} comprobante${c.documentos === 1 ? "" : "s"}`}
                  valor={importe(c.total)}
                  max={maxCuenta}
                />
              ))}
            </ul>
          </div>
        </div>
      )}
    </Card>
  );
}

function OrigenYTerceroCard({ resumen }: { resumen: EgresosResumen }): JSX.Element {
  const maxOrigen = importe(resumen.por_origen[0]?.total);
  const maxTercero = importe(resumen.por_tercero[0]?.total);
  return (
    <Card
      header={
        <div>
          <h2 className="font-semibold text-text-primary">¿De dónde salió y a quién se pagó?</h2>
          <p className="text-xs text-text-muted">Cuenta acreditada (caja o banco) y terceros con más pagos</p>
        </div>
      }
    >
      {resumen.por_origen.length === 0 ? (
        <p className="py-6 text-center text-sm text-text-muted">Sin egresos en el mes.</p>
      ) : (
        <div className="space-y-4">
          <ul aria-label="Egresos por origen del dinero" className="space-y-1.5">
            {resumen.por_origen.map((o) => (
              <BarraFila
                key={`${o.tipo}-${o.cuenta}`}
                titulo={ORIGEN_LABEL[o.tipo] ?? o.tipo}
                subtitulo={`${o.cuenta ? `${o.cuenta} ${o.nombre} · ` : ""}${o.documentos} comprobante${o.documentos === 1 ? "" : "s"}`}
                valor={importe(o.total)}
                max={maxOrigen}
              />
            ))}
          </ul>
          <div>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-text-muted">A quién</h3>
            <ul aria-label="Egresos por tercero" className="space-y-1.5">
              {resumen.por_tercero.map((t) => (
                <BarraFila
                  key={`${t.nit}-${t.nombre}`}
                  titulo={t.nombre || t.nit || "Sin tercero"}
                  subtitulo={`${t.nit ? `NIT ${t.nit} · ` : ""}${t.documentos} comprobante${t.documentos === 1 ? "" : "s"}`}
                  valor={importe(t.total)}
                  max={maxTercero}
                />
              ))}
            </ul>
          </div>
        </div>
      )}
    </Card>
  );
}

function EstadoChip({ egreso }: { egreso: Egreso }): JSX.Element | null {
  if (!egreso.anulado) return null;
  return (
    <span className="ml-1 inline-flex rounded-full bg-red-100 px-2 py-0.5 text-[0.6875rem] font-semibold text-red-800">
      Anulado
    </span>
  );
}

function DetalleContable({ egreso }: { egreso: Egreso }): JSX.Element {
  if (egreso.lineas.length === 0) {
    return <p className="text-xs text-text-muted">Este comprobante no tiene detalle contable en SgHermes.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs sm:min-w-[28rem]">
        <caption className="sr-only">Detalle contable de {egreso.documento}</caption>
        <thead>
          <tr className="text-left text-text-muted">
            <th scope="col" className="py-1 pr-2 font-medium">Cuenta</th>
            <th scope="col" className="hidden py-1 pr-2 font-medium sm:table-cell">Detalle</th>
            <th scope="col" className="py-1 pr-2 text-right font-medium">Débito</th>
            <th scope="col" className="py-1 text-right font-medium">Crédito</th>
          </tr>
        </thead>
        <tbody>
          {egreso.lineas.map((l) => (
            <tr key={`${l.item}-${l.cuenta}-${l.debito}-${l.credito}`} className="border-t border-border">
              <td className="py-1 pr-2">
                <span className="font-mono">{l.cuenta}</span>
                {l.nombre_cuenta && <span className="block text-text-muted">{l.nombre_cuenta}</span>}
              </td>
              <td className="hidden py-1 pr-2 sm:table-cell">{l.detalle}</td>
              <td className="py-1 pr-2 text-right tabular-nums">{importe(l.debito) ? formatMoneyFull(importe(l.debito)) : ""}</td>
              <td className="py-1 text-right tabular-nums">{importe(l.credito) ? formatMoneyFull(importe(l.credito)) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ComprobantesCard({
  egresos,
  mes,
  truncado,
  totalDocumentos,
}: {
  egresos: Egreso[];
  mes: string;
  truncado: boolean;
  totalDocumentos: number;
}): JSX.Element {
  const [abierto, setAbierto] = useState<string | null>(null);
  const alternar = (documento: string) => setAbierto((actual) => (actual === documento ? null : documento));

  return (
    <Card
      header={
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-semibold text-text-primary">Comprobantes de {mesLargo(mes)}</h2>
          <span className="text-xs text-text-muted">click → detalle contable</span>
        </div>
      }
    >
      {egresos.length === 0 ? (
        <p className="py-8 text-center text-sm text-text-muted">No hay comprobantes de egreso en {mesLargo(mes)}.</p>
      ) : (
        <>
          <ul aria-label="Comprobantes de egreso" className="space-y-2 lg:hidden">
            {egresos.map((e) => (
              <li key={e.documento} className={`rounded-lg border border-border p-3 ${e.anulado ? "opacity-60" : ""}`}>
                <button
                  type="button"
                  onClick={() => alternar(e.documento)}
                  aria-expanded={abierto === e.documento}
                  className="flex w-full items-start justify-between gap-3 text-left"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-text-primary">
                      {e.documento}
                      <EstadoChip egreso={e} />
                    </p>
                    <p className="text-xs text-text-muted">{e.fecha} {formatoHora12(e.hora)} · {e.tercero || e.nit}</p>
                    <p className="mt-0.5 break-words text-xs text-text-secondary">{e.concepto || e.nombre_cuenta}</p>
                  </div>
                  <span className={`shrink-0 text-sm font-semibold tabular-nums ${e.anulado ? "line-through" : ""}`}>
                    {formatMoneyFull(importe(e.total))}
                  </span>
                </button>
                {abierto === e.documento && (
                  <div className="mt-2 border-t border-border pt-2">
                    <DetalleContable egreso={e} />
                  </div>
                )}
              </li>
            ))}
          </ul>

          <div className="hidden overflow-x-auto lg:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-text-muted">
                  <th scope="col" className="py-2 pr-3 font-medium">Fecha</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Documento</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Tercero</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Concepto</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Cuenta</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Salió de</th>
                  <th scope="col" className="py-2 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {egresos.map((e) => (
                  <Fragment key={e.documento}>
                    <tr
                      className={`cursor-pointer border-b border-border hover:bg-surface-alt ${e.anulado ? "opacity-60" : ""}`}
                      onClick={() => alternar(e.documento)}
                    >
                      <td className="whitespace-nowrap py-2 pr-3 tabular-nums">{e.fecha} <span className="text-text-muted">{formatoHora12(e.hora)}</span></td>
                      <td className="whitespace-nowrap py-2 pr-3">
                        <button
                          type="button"
                          aria-expanded={abierto === e.documento}
                          onClick={(ev) => { ev.stopPropagation(); alternar(e.documento); }}
                          className="font-semibold text-primary hover:underline"
                        >
                          {e.documento}
                        </button>
                        <EstadoChip egreso={e} />
                      </td>
                      <td className="max-w-[14rem] py-2 pr-3">
                        <span className="block truncate">{e.tercero || "—"}</span>
                        {e.nit && <span className="block text-xs text-text-muted">NIT {e.nit}</span>}
                      </td>
                      <td className="max-w-[16rem] py-2 pr-3"><span className="line-clamp-2">{e.concepto || "—"}</span></td>
                      <td className="max-w-[14rem] py-2 pr-3">
                        <span className="block truncate">{e.nombre_cuenta || "—"}</span>
                        {e.cuenta && <span className="block font-mono text-xs text-text-muted">{e.cuenta}</span>}
                      </td>
                      <td className="whitespace-nowrap py-2 pr-3 text-xs">{ORIGEN_LABEL[e.origen_tipo] ?? e.origen_tipo}</td>
                      <td className={`whitespace-nowrap py-2 text-right font-semibold tabular-nums ${e.anulado ? "line-through" : ""}`}>
                        {formatMoneyFull(importe(e.total))}
                      </td>
                    </tr>
                    {abierto === e.documento && (
                      <tr className="border-b border-border bg-surface-alt/50">
                        <td colSpan={7} className="px-3 py-2">
                          <DetalleContable egreso={e} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {truncado && (
            <p className="mt-2 text-xs text-text-muted">
              Se muestran {egresos.length} de {totalDocumentos} comprobantes; los totales cuentan todos.
            </p>
          )}
        </>
      )}
    </Card>
  );
}
