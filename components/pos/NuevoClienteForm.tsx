"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ErpApiError } from "@/lib/erp/errors";
import { generateIdempotencyKey } from "@/lib/erp/idempotency";
import {
  TIPNIT_CEDULA,
  TIPNIT_NIT,
  TIPOS_DOCUMENTO,
  type TipoDocumento,
} from "@/lib/erp/tiposDocumento";
import { nitVerificationDigit } from "@/lib/erp/validation";
import {
  buscarClientes,
  crearCliente,
  validarNuevoCliente,
  type ClientePOS,
  type NuevoCliente,
} from "@/lib/pos/clientes";

interface NuevoClienteFormProps {
  /** Lo que el cajero buscó: si son dígitos es el documento, si no el nombre. */
  semilla: string;
  onCreado: (cliente: ClientePOS) => void;
  onCancelar: () => void;
}

function datosIniciales(semilla: string): NuevoCliente {
  const texto = semilla.trim();
  const esDocumento = /^\d+$/.test(texto);
  return {
    tipnit: TIPNIT_CEDULA,
    nitter: esDocumento ? texto : "",
    nombres: esDocumento ? "" : texto,
    apellidos: "",
    razsoc: "",
    telter: "",
    dirter: "",
    email: "",
  };
}

const INPUT =
  "mt-1 w-full rounded-lg border bg-surface px-3 py-2 text-sm font-normal text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/20";

function Campo({
  id,
  label,
  error,
  children,
  className = "",
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div className={className}>
      <label htmlFor={id} className="text-xs font-bold text-text-secondary">
        {label}
      </label>
      {children}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs font-medium text-rose-700">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Alta de un cliente desde la caja. Queda en el maestro de terceros de
 * SgHermes (como cliente, activo) y se usa de una vez en la venta.
 */
export function NuevoClienteForm({
  semilla,
  onCreado,
  onCancelar,
}: NuevoClienteFormProps): JSX.Element {
  const baseId = useId();
  const [datos, setDatos] = useState<NuevoCliente>(() => datosIniciales(semilla));
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [existente, setExistente] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const claveRef = useRef(generateIdempotencyKey());
  const primerCampoRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    primerCampoRef.current?.focus();
  }, []);

  const esNit = datos.tipnit === TIPNIT_NIT;
  const dv = esNit && /^\d{3,15}$/.test(datos.nitter) ? nitVerificationDigit(datos.nitter) : "";
  const id = (campo: string): string => `${baseId}-${campo}`;

  function cambiar<K extends keyof NuevoCliente>(campo: K, valor: NuevoCliente[K]): void {
    setDatos((prev) => ({ ...prev, [campo]: valor }));
    if (errores[campo]) {
      setErrores((prev) => {
        const siguiente = { ...prev };
        delete siguiente[campo];
        return siguiente;
      });
    }
    // Otro documento: la clave de idempotencia anterior ya no aplica.
    if (campo === "nitter" || campo === "tipnit") {
      claveRef.current = generateIdempotencyKey();
      setExistente(false);
      setMensaje(null);
    }
  }

  function atributos(campo: string): Record<string, string | boolean | undefined> {
    return {
      id: id(campo),
      "aria-invalid": errores[campo] ? true : undefined,
      "aria-describedby": errores[campo] ? `${id(campo)}-error` : undefined,
    };
  }

  function borde(campo: string): string {
    return errores[campo] ? "border-rose-400" : "border-border focus:border-primary";
  }

  async function usarExistente(): Promise<void> {
    setGuardando(true);
    try {
      const encontrados = await buscarClientes(datos.nitter);
      const exacto = encontrados.find((c) => c.nitter === datos.nitter.trim());
      if (exacto) {
        onCreado(exacto);
        return;
      }
      setMensaje("No se pudo traer el cliente existente. Búscalo por su documento.");
    } catch {
      setMensaje("No se pudo traer el cliente existente. Búscalo por su documento.");
    } finally {
      setGuardando(false);
    }
  }

  async function enviar(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (guardando) return;
    const limpios: NuevoCliente = {
      ...datos,
      nitter: datos.nitter.trim(),
      // El NIT lleva razón social; la cédula, nombres y apellidos.
      razsoc: esNit ? datos.razsoc : "",
      nombres: esNit ? "" : datos.nombres,
      apellidos: esNit ? "" : datos.apellidos,
    };
    const locales = validarNuevoCliente(limpios);
    setErrores(locales);
    setMensaje(null);
    setExistente(false);
    if (Object.keys(locales).length > 0) return;

    setGuardando(true);
    try {
      const creado = await crearCliente(limpios, claveRef.current);
      onCreado(creado);
    } catch (err) {
      if (err instanceof ErpApiError) {
        if (err.status === 409) {
          setExistente(true);
          setMensaje(`Ya existe un tercero con el documento ${limpios.nitter}.`);
        } else {
          setErrores(err.fields);
          setMensaje(err.message);
        }
      } else {
        setMensaje("No se pudo crear el cliente. Revisa la conexión e intenta de nuevo.");
      }
    } finally {
      setGuardando(false);
    }
  }

  return (
    <form onSubmit={(e) => void enviar(e)} noValidate className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-text-primary">Nuevo cliente</h3>
        <p className="text-[11px] text-text-muted">
          Queda en Terceros de SgHermes y se usa en esta venta.
        </p>
      </div>

      <fieldset>
        <legend className="text-xs font-bold text-text-secondary">Tipo de documento</legend>
        <div className="mt-1 inline-flex rounded-lg border border-border bg-surface p-0.5">
          {TIPOS_DOCUMENTO.map((tipo) => (
            <label
              key={tipo.value}
              title={tipo.label}
              className={`cursor-pointer rounded-md px-3 py-1.5 text-xs font-bold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/30 ${
                datos.tipnit === tipo.value
                  ? "bg-primary text-primary-fg"
                  : "text-text-secondary hover:bg-surface-alt"
              }`}
            >
              <input
                type="radio"
                name={id("tipnit")}
                value={tipo.value}
                checked={datos.tipnit === tipo.value}
                onChange={() => cambiar("tipnit", tipo.value as TipoDocumento)}
                className="sr-only"
              />
              {tipo.corto}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <Campo id={id("nitter")} label="Número de documento *" error={errores.nitter}>
          <div className="flex items-center gap-2">
            <input
              ref={primerCampoRef}
              {...atributos("nitter")}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={15}
              value={datos.nitter}
              onChange={(e) => cambiar("nitter", e.target.value.replace(/\D/g, ""))}
              className={`${INPUT} ${borde("nitter")} font-mono`}
            />
            {esNit && (
              <span
                className="mt-1 shrink-0 rounded-lg border border-border bg-surface-alt px-2.5 py-2 font-mono text-sm text-text-secondary"
                title="Dígito de verificación: se calcula solo"
              >
                DV {dv || "–"}
              </span>
            )}
          </div>
        </Campo>

        {esNit ? (
          <Campo id={id("razsoc")} label="Razón social *" error={errores.razsoc}>
            <input
              {...atributos("razsoc")}
              type="text"
              autoComplete="off"
              maxLength={100}
              value={datos.razsoc}
              onChange={(e) => cambiar("razsoc", e.target.value)}
              className={`${INPUT} ${borde("razsoc")}`}
            />
          </Campo>
        ) : (
          <>
            <Campo id={id("nombres")} label="Nombres *" error={errores.nombres}>
              <input
                {...atributos("nombres")}
                type="text"
                autoComplete="off"
                maxLength={61}
                value={datos.nombres}
                onChange={(e) => cambiar("nombres", e.target.value)}
                className={`${INPUT} ${borde("nombres")}`}
              />
            </Campo>
            <Campo id={id("apellidos")} label="Apellidos" error={errores.apellidos}>
              <input
                {...atributos("apellidos")}
                type="text"
                autoComplete="off"
                maxLength={61}
                value={datos.apellidos}
                onChange={(e) => cambiar("apellidos", e.target.value)}
                className={`${INPUT} ${borde("apellidos")}`}
              />
            </Campo>
          </>
        )}

        <Campo id={id("telter")} label="Teléfono *" error={errores.telter}>
          <input
            {...atributos("telter")}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            maxLength={50}
            value={datos.telter}
            onChange={(e) => cambiar("telter", e.target.value)}
            className={`${INPUT} ${borde("telter")}`}
          />
        </Campo>
        <Campo id={id("dirter")} label="Dirección *" error={errores.dirter}>
          <input
            {...atributos("dirter")}
            type="text"
            autoComplete="off"
            maxLength={100}
            value={datos.dirter}
            onChange={(e) => cambiar("dirter", e.target.value)}
            className={`${INPUT} ${borde("dirter")}`}
          />
        </Campo>
        <Campo
          id={id("email")}
          label="Correo (opcional)"
          error={errores.email}
          className={esNit ? "" : "sm:col-span-2"}
        >
          <input
            {...atributos("email")}
            type="email"
            autoComplete="off"
            maxLength={100}
            value={datos.email}
            onChange={(e) => cambiar("email", e.target.value)}
            className={`${INPUT} ${borde("email")}`}
          />
        </Campo>
      </div>

      {mensaje && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900"
        >
          <span>{mensaje}</span>
          {existente && (
            <button
              type="button"
              onClick={() => void usarExistente()}
              disabled={guardando}
              className="rounded-md bg-amber-900 px-2.5 py-1 text-xs font-bold text-white disabled:opacity-60"
            >
              Usar ese cliente
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancelar}
          className="rounded-lg border border-border bg-surface px-3 py-2 text-xs font-semibold text-text-secondary hover:bg-surface-alt"
        >
          Volver a buscar
        </button>
        <button
          type="submit"
          disabled={guardando}
          className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-primary-fg disabled:opacity-60"
        >
          {guardando ? "Guardando…" : "Crear y usar en la venta"}
        </button>
      </div>
    </form>
  );
}
