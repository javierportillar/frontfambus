"use client";

import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import {
  type AjustesRoles,
  type RolAjustable,
  conAjuste,
  guardarAjustesRoles,
  useAjustesRoles,
} from "@/lib/admin/ajustesRoles";

const ROLES: { rol: RolAjustable; etiqueta: string }[] = [
  { rol: "gerente", etiqueta: "Gerencia" },
  { rol: "vendedor", etiqueta: "Vendedor" },
];

/**
 * Qué ve cada rol, además de sus módulos. Hoy: el margen en Ventas.
 * Se guarda al cambiar el interruptor.
 */
export function AjustesPorRol(): JSX.Element {
  const { data, error, isLoading, mutate } = useAjustesRoles();
  const [guardando, setGuardando] = useState<RolAjustable | null>(null);
  const [mensaje, setMensaje] = useState<{ texto: string; error: boolean } | null>(null);

  async function cambiar(actual: AjustesRoles, rol: RolAjustable, veMargen: boolean): Promise<void> {
    const nuevos = conAjuste(actual, rol, { ve_margen: veMargen });
    setGuardando(rol);
    setMensaje(null);
    try {
      // La respuesta del guardado es la verdad: otra PC puede tener la lista
      // en caché hasta un minuto.
      const guardados = await guardarAjustesRoles(nuevos);
      await mutate(guardados, { revalidate: false });
      setMensaje({ texto: "Guardado. Se aplica al volver a abrir Ventas.", error: false });
    } catch (e) {
      setMensaje({
        texto: e instanceof Error ? e.message : "No se pudo guardar el ajuste.",
        error: true,
      });
    } finally {
      setGuardando(null);
    }
  }

  return (
    <Card header={<h2 className="text-sm font-semibold text-text-primary">Ajustes por rol</h2>}>
      <p className="mb-3 text-sm text-text-muted">
        Quien no ve el margen encuentra en Ventas sólo los valores de venta: sin costo,
        ganancia ni margen. Aplica a todos los usuarios de ese rol. El admin siempre lo ve.
        Mientras no lo cambies, Gerencia lo ve y los vendedores no.
      </p>

      {isLoading && !data ? (
        <Skeleton className="h-24 w-full" />
      ) : error || !data ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          No se pudieron cargar los ajustes por rol. Reintentá en unos minutos.
        </p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-[0.7rem] uppercase tracking-wide text-text-muted">
              <th className="py-2 pr-2">Rol</th>
              <th className="py-2">Ve margen y costo en Ventas</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border/60">
              <td className="py-2 pr-2 font-medium text-text-primary">Admin</td>
              <td className="py-2 text-text-muted">Siempre</td>
            </tr>
            {ROLES.map(({ rol, etiqueta }) => {
              const activo = data[rol].ve_margen;
              const id = `ve-margen-${rol}`;
              return (
                <tr key={rol} className="border-b border-border/60">
                  <td className="py-2 pr-2 font-medium text-text-primary">
                    <label htmlFor={id}>{etiqueta}</label>
                  </td>
                  <td className="py-2">
                    <button
                      id={id}
                      type="button"
                      role="switch"
                      aria-checked={activo}
                      disabled={guardando !== null}
                      onClick={() => void cambiar(data, rol, !activo)}
                      className={`inline-flex items-center gap-2 rounded-full px-1 py-1 text-xs font-semibold disabled:opacity-60 ${
                        activo ? "text-emerald-800" : "text-text-muted"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`relative h-5 w-9 rounded-full transition-colors ${
                          activo ? "bg-emerald-600" : "bg-border"
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${
                            activo ? "left-[1.125rem]" : "left-0.5"
                          }`}
                        />
                      </span>
                      {guardando === rol ? "Guardando…" : activo ? "Sí" : "No"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {mensaje && (
        <p
          role={mensaje.error ? "alert" : "status"}
          className={`mt-3 rounded-lg border px-3 py-2 text-sm ${
            mensaje.error
              ? "border-red-200 bg-red-50 text-red-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-800"
          }`}
        >
          {mensaje.texto}
        </p>
      )}
    </Card>
  );
}
