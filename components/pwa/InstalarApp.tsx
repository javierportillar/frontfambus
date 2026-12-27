"use client";

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { useAuthStore } from "@/lib/auth/store";
import { iconoApp } from "@/lib/pwa/manifest";
import { useInstalacion, useInstalacionStore } from "@/lib/pwa/instalacion";
import { getTenantDisplay } from "@/lib/tenant/config";

/** Invitación a instalar la app. Sólo en el navegador de un teléfono o tableta. */
export function InvitacionInstalar(): JSX.Element | null {
  const tenant = useAuthStore((s) => s.currentTenant);
  const { invitar, instalar, descartar } = useInstalacion();
  if (!invitar) return null;
  const nombre = (tenant && getTenantDisplay(tenant)?.name) || "la app";
  return (
    <section
      aria-label="Instalar la app"
      className="flex items-center gap-3 border-b border-border bg-surface px-4 py-2.5 lg:hidden"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={iconoApp(tenant)} alt="" className="h-10 w-10 shrink-0 rounded-xl border border-border" />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-sm font-bold text-text-primary">Instala {nombre}</p>
        <p className="text-xs text-text-muted">Pantalla completa, sin barras</p>
      </div>
      <button
        type="button"
        onClick={() => void instalar()}
        className="h-10 shrink-0 rounded-full bg-primary px-4 text-sm font-bold text-primary-fg active:scale-95"
      >
        Instalar
      </button>
      <button
        type="button"
        onClick={descartar}
        aria-label="Ahora no"
        className="-mr-2 flex h-10 w-8 shrink-0 items-center justify-center text-text-muted"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4" aria-hidden="true">
          <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" />
        </svg>
      </button>
    </section>
  );
}

function Paso({ numero, children }: { numero: number; children: ReactNode }): JSX.Element {
  return (
    <li className="flex gap-3">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-black text-primary-fg">
        {numero}
      </span>
      <p className="pt-0.5 text-sm leading-relaxed text-text-secondary">{children}</p>
    </li>
  );
}

/** Pasos para instalarla a mano (iPhone siempre; Android sin aviso del navegador). */
export function GuiaInstalar(): JSX.Element | null {
  const abierta = useInstalacionStore((s) => s.guiaAbierta);
  const cerrar = useInstalacionStore((s) => s.cerrarGuia);
  const { telefono } = useInstalacion();
  const cerrarRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!abierta) return;
    cerrarRef.current?.focus();
    const alTeclado = (e: KeyboardEvent): void => {
      if (e.key === "Escape") cerrar();
    };
    window.addEventListener("keydown", alTeclado);
    return () => window.removeEventListener("keydown", alTeclado);
  }, [abierta, cerrar]);

  if (!abierta) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/45 sm:items-center"
      onClick={(e) => {
        if (e.target === e.currentTarget) cerrar();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="guia-instalar-titulo"
        className="app-sheet w-full max-w-lg rounded-t-3xl bg-surface p-5 shadow-2xl sm:rounded-3xl"
      >
        <h2 id="guia-instalar-titulo" className="text-lg font-black text-text-primary">
          Instalar en tu {telefono === "ios" ? "iPhone o iPad" : "teléfono"}
        </h2>
        <p className="mt-1 text-sm text-text-muted">
          Se abre desde su ícono, a pantalla completa y sin las barras del navegador.
        </p>

        <ol className="mt-4 space-y-3">
          {telefono === "ios" ? (
            <>
              <Paso numero={1}>
                Abre esta página en <strong className="text-text-primary">Safari</strong>. Si arriba a
                la izquierda ves una <strong className="text-text-primary">X</strong>, toca la brújula
                de abajo a la derecha.
              </Paso>
              <Paso numero={2}>
                Toca <strong className="text-text-primary">Compartir</strong> (el cuadro con la flecha
                hacia arriba). Si no lo ves, está en el botón de los tres puntos.
              </Paso>
              <Paso numero={3}>
                Elige <strong className="text-text-primary">Agregar a Inicio</strong>, deja activada la
                opción de abrirla como app y toca <strong className="text-text-primary">Agregar</strong>.
              </Paso>
              <Paso numero={4}>
                Si ya tenías un ícono anterior, bórralo y usa el nuevo.
              </Paso>
            </>
          ) : (
            <>
              <Paso numero={1}>
                Abre esta página en <strong className="text-text-primary">Chrome</strong> y toca el
                menú de los tres puntos.
              </Paso>
              <Paso numero={2}>
                Elige <strong className="text-text-primary">Instalar app</strong> o{" "}
                <strong className="text-text-primary">Agregar a la pantalla principal</strong>.
              </Paso>
              <Paso numero={3}>Ábrela desde el ícono nuevo.</Paso>
            </>
          )}
        </ol>

        <button
          ref={cerrarRef}
          type="button"
          onClick={cerrar}
          className="mt-5 h-12 w-full rounded-2xl bg-primary text-base font-bold text-primary-fg active:scale-[0.98]"
        >
          Entendido
        </button>
      </div>
    </div>
  );
}
