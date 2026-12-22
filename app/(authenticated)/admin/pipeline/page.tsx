"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuthStore } from "@/lib/auth/store";
import { getTenantDisplay } from "@/lib/tenant/config";
import { usePipelineActividad, usePipelineRun } from "@/lib/api/hooks";
import {
  conSigno,
  diaYHora,
  duracion,
  esHoy,
  nombreTabla,
  otrosCambios,
  resumenNuevo,
  soloDia,
  soloHora,
  textoEnvio,
  type ActividadPipeline,
  type CargaDatos,
  type EstadoCarga,
  type FiltroCargas,
  type TonoEnvio,
} from "@/lib/pipeline/actividad";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Table } from "@/components/ui/Table";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/ErrorState";
import { BackendSourceCard } from "@/components/admin/BackendSourceCard";

const FILTROS: { value: FiltroCargas; label: string }[] = [
  { value: "todas", label: "Todas" },
  { value: "novedades", label: "Con datos nuevos" },
  { value: "fallidas", label: "Fallidas" },
];

const ESTADOS: Record<EstadoCarga, { label: string; variant: "success" | "error" | "info" | "warning" }> = {
  success: { label: "Terminó bien", variant: "success" },
  failed: { label: "Falló", variant: "error" },
  running: { label: "En curso", variant: "info" },
  interrumpida: { label: "Se cortó", variant: "warning" },
};

const TONOS: Record<TonoEnvio, string> = {
  bien: "text-success",
  mal: "text-error",
  neutro: "text-text-muted",
};

function Estado({ estado }: { estado: EstadoCarga }): JSX.Element {
  return <Badge variant={ESTADOS[estado].variant} className="whitespace-nowrap">{ESTADOS[estado].label}</Badge>;
}

// ── Resumen ──────────────────────────────────────────────────────────

function Resumen({ resumen }: { resumen: ActividadPipeline["resumen"] }): JSX.Element {
  const carga = resumen.ultima_carga;
  const dia = resumen.por_dia[resumen.por_dia.length - 1];
  const tarjetas = [
    {
      label: "Última carga",
      valor: carga ? soloHora(carga.fin ?? carga.inicio) : "—",
      nota: carga ? `${soloDia(carga.inicio)} · ${ESTADOS[carga.estado].label}` : "Sin datos",
    },
    {
      label: "Último envío a la nube",
      valor: resumen.ultimo_envio ? soloHora(resumen.ultimo_envio) : "—",
      nota: resumen.ultimo_envio
        ? soloDia(resumen.ultimo_envio)
        : "Aparecerá cuando el PC haga su próximo envío",
    },
    {
      label: "Última factura recibida",
      valor: !resumen.ultima_factura
        ? "—"
        : resumen.ultima_factura.length === 10
          ? soloDia(resumen.ultima_factura)
          : soloHora(resumen.ultima_factura),
      nota: resumen.ultima_factura && resumen.ultima_factura.length > 10 ? soloDia(resumen.ultima_factura) : "",
    },
    {
      label: dia && !esHoy(dia.dia) ? `Facturas que llegaron el ${soloDia(dia.dia)}` : "Facturas que llegaron hoy",
      valor: dia ? dia.facturas.toLocaleString("es-CO") : "—",
      nota: dia ? `${dia.cargas} cargas · ${dia.fallidas} con problemas` : "",
    },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {tarjetas.map((t) => (
        <Card key={t.label}>
          <p className="text-xs font-medium text-text-muted">{t.label}</p>
          <p className="mt-0.5 text-xl font-bold text-text-primary">{t.valor}</p>
          <p className="text-xs text-text-muted">{t.nota}</p>
        </Card>
      ))}
    </div>
  );
}

// ── Detalle ──────────────────────────────────────────────────────────

function Detalle({ carga, onClose }: { carga: CargaDatos; onClose: () => void }): JSX.Element {
  const { data, isLoading } = usePipelineRun(carga.id);
  const registros = data?.steps?.filter((paso) => paso.log_excerpt && paso.step_name !== "envio_nube") ?? [];

  useEffect(() => {
    const cerrar = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", cerrar);
    return () => window.removeEventListener("keydown", cerrar);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Detalle de la carga"
        className="mx-4 max-h-[80vh] w-full max-w-xl space-y-4 overflow-y-auto rounded-xl bg-surface p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold text-text-primary">Carga del {diaYHora(carga.inicio)}</h2>
            <p className="text-xs text-text-muted">
              {carga.fin ? `Terminó a las ${soloHora(carga.fin)}` : "Sin hora de cierre"}
              {carga.duracion_segundos !== null && ` · duró ${duracion(carga.duracion_segundos)}`} · n.º {carga.id}
            </p>
          </div>
          <button onClick={onClose} aria-label="Cerrar" className="text-sm text-text-muted hover:text-text-primary">
            ✕
          </button>
        </div>

        <Estado estado={carga.estado} />
        {carga.estado === "failed" && (
          <p className="break-words text-sm text-error">{carga.error ?? "El PC no guardó el motivo de la falla."}</p>
        )}
        {carga.estado === "interrumpida" && (
          <p className="text-sm text-text-secondary">
            Empezó pero nunca terminó: el PC se apagó o la tarea se cerró a la mitad.
          </p>
        )}

        <section>
          <h3 className="mb-1 text-sm font-semibold text-text-primary">Qué cambió frente a la carga anterior</h3>
          {carga.tablas.length === 0 ? (
            <p className="text-sm text-text-muted">{resumenNuevo(carga)}.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-text-muted">
                  <th className="py-1 text-left font-medium">Dato</th>
                  <th className="py-1 text-right font-medium">Antes</th>
                  <th className="py-1 text-right font-medium">Ahora</th>
                  <th className="py-1 text-right font-medium">Diferencia</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                {carga.tablas.map((t) => (
                  <tr key={t.tabla}>
                    <td className="py-1.5 text-text-primary">{nombreTabla(t.tabla)}</td>
                    <td className="py-1.5 text-right text-text-muted">{t.antes.toLocaleString("es-CO")}</td>
                    <td className="py-1.5 text-right text-text-muted">{t.ahora.toLocaleString("es-CO")}</td>
                    <td className="py-1.5 text-right font-semibold text-text-primary">{conSigno(t.nuevas)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section>
          <h3 className="mb-1 text-sm font-semibold text-text-primary">Envío a la nube</h3>
          <p className={`text-sm ${TONOS[textoEnvio(carga).tono]}`}>{textoEnvio(carga).texto}</p>
          {(carga.envio?.error ?? carga.envio?.detalle) && (
            <p className="break-words text-xs text-text-muted">{carga.envio?.error ?? carga.envio?.detalle}</p>
          )}
        </section>

        {isLoading && <Skeleton className="h-8 rounded-lg" />}
        {registros.map((paso) => (
          <details key={paso.id}>
            <summary className="cursor-pointer text-xs text-text-muted">Registro técnico</summary>
            <pre className="mt-1 max-h-48 overflow-auto rounded bg-surface-dark px-2 py-1 text-[0.625rem] text-text-inverse/70">
              {paso.log_excerpt}
            </pre>
          </details>
        ))}
      </div>
    </div>
  );
}

// ── Página ───────────────────────────────────────────────────────────

function Cuando({ carga }: { carga: CargaDatos }): JSX.Element {
  const fin = carga.fin ? soloHora(carga.fin) : null;
  return (
    <div className="whitespace-nowrap">
      <p className="font-medium text-text-primary">
        {soloDia(carga.desde)}, {soloHora(carga.desde)}
        {fin && fin !== soloHora(carga.desde) && ` – ${fin}`}
      </p>
      <p className="text-xs text-text-muted">
        {carga.veces > 1
          ? `${carga.veces} intentos seguidos`
          : carga.tipo === "captura"
            ? "Busca ventas nuevas"
            : "Carga completa"}
      </p>
    </div>
  );
}

export default function PipelinePage(): JSX.Element {
  const router = useRouter();
  const role = useAuthStore((s) => s.role);
  const currentTenant = useAuthStore((s) => s.currentTenant) ?? "motoshop";
  const tenantName = getTenantDisplay(currentTenant)?.name ?? currentTenant;
  const [filtro, setFiltro] = useState<FiltroCargas>("todas");
  const [elegida, setElegida] = useState<CargaDatos | null>(null);
  const { data, error, isLoading } = usePipelineActividad(filtro);

  useEffect(() => {
    if (role === "vendedor") router.push("/");
  }, [role, router]);
  if (role === "vendedor") return <></>;

  return (
    <div className="space-y-4">
      <Link href="/" className="text-sm text-accent hover:underline">← Volver a inicio</Link>

      <div>
        <h1 className="text-xl font-bold text-text-primary">Actualización de datos</h1>
        <p className="max-w-2xl text-sm text-text-muted">
          En cada carga, el PC de <span className="font-medium text-text-primary">{tenantName}</span> lee lo nuevo de
          SgHermes y manda una copia a la nube. Las cajas no dependen de esto para vender.
        </p>
        <Link href="/admin/data-catalog" className="mt-1 inline-block text-xs text-accent hover:underline">
          Ver tablas generadas →
        </Link>
      </div>

      {role === "admin" && <BackendSourceCard />}

      {data && <Resumen resumen={data.resumen} />}

      <div className="flex flex-wrap gap-1" role="group" aria-label="Filtrar cargas">
        {FILTROS.map((f) => (
          <button
            key={f.value}
            onClick={() => setFiltro(f.value)}
            aria-pressed={filtro === f.value}
            className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
              filtro === f.value
                ? "bg-primary text-primary-fg"
                : "bg-surface-alt text-text-secondary hover:bg-surface-alt/80"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {error && !data && (
        <ErrorState title="Error" message="No se pudo leer el historial de cargas." severity="warning" />
      )}
      {isLoading && !data && (
        <div className="space-y-2">
          {[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-12 rounded-lg" />)}
        </div>
      )}

      {data && (
        <Table
          columns={[
            { header: "Cuándo", cell: (c: CargaDatos) => <Cuando carga={c} /> },
            { header: "Resultado", cell: (c: CargaDatos) => <Estado estado={c.estado} /> },
            {
              header: "Qué llegó nuevo",
              cell: (c: CargaDatos) => (
                <div className="min-w-[11rem]">
                  <p className={c.facturas_nuevas ? "font-semibold text-text-primary" : "text-text-muted"}>
                    {resumenNuevo(c)}
                  </p>
                  {otrosCambios(c) && <p className="text-xs text-text-muted">{otrosCambios(c)}</p>}
                </div>
              ),
            },
            {
              header: "Última factura",
              cell: (c: CargaDatos) => (
                <span className="whitespace-nowrap text-text-secondary">
                  {c.ultima_factura ? diaYHora(c.ultima_factura) : "—"}
                </span>
              ),
            },
            {
              header: "Envío a la nube",
              cell: (c: CargaDatos) => (
                <span className={`whitespace-nowrap ${TONOS[textoEnvio(c).tono]}`}>{textoEnvio(c).texto}</span>
              ),
            },
            {
              header: "",
              align: "right",
              cell: (c: CargaDatos) => (
                <button onClick={() => setElegida(c)} className="text-xs font-medium text-accent hover:underline">
                  Detalle
                </button>
              ),
            },
          ]}
          data={data.cargas}
          keyFn={(c: CargaDatos) => String(c.id)}
          emptyMessage="No hay cargas con ese filtro en los últimos 14 días."
        />
      )}

      {data && data.resumen.por_dia.length > 0 && (
        <Card header={<h2 className="font-semibold text-text-primary">Por día</h2>}>
          <Table
            columns={[
              { header: "Día", cell: (d) => (esHoy(d.dia) ? "Hoy" : soloDia(d.dia)) },
              { header: "Facturas que llegaron", align: "right", cell: (d) => d.facturas.toLocaleString("es-CO") },
              { header: "Cargas", align: "right", cell: (d) => d.cargas.toLocaleString("es-CO") },
              { header: "Con problemas", align: "right", cell: (d) => d.fallidas.toLocaleString("es-CO") },
            ]}
            data={[...data.resumen.por_dia].reverse()}
            keyFn={(d) => d.dia}
          />
          <p className="mt-2 text-xs text-text-muted">
            Cuenta el día en que la factura llegó a la app; una venta de la noche puede llegar al día siguiente.
          </p>
        </Card>
      )}

      {elegida && <Detalle carga={elegida} onClose={() => setElegida(null)} />}
    </div>
  );
}
