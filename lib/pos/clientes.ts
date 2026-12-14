/**
 * Clientes de la caja: buscar y crear terceros de SgHermes desde el POS.
 *
 * `GET/POST /api/pos/customers` piden sólo el permiso de vender (el cajero no
 * necesita Maestros). Una PC que todavía no bajó ese backend (las PCs se
 * actualizan cada 30 min) responde 404: entonces se usa Maestros → Terceros,
 * que sirve a admin/gerente.
 */

import { apiFetch } from "@/lib/api/client";
import { createTercero, listTerceros } from "@/lib/erp/client";
import { ErpApiError, toErpApiError } from "@/lib/erp/errors";
import {
  TIPNIT_NIT,
  normalizarTipnit,
  type TipoDocumento,
} from "@/lib/erp/tiposDocumento";
import { nitVerificationDigit } from "@/lib/erp/validation";
import type { Customer } from "./types";

/** Cliente tal como lo muestra la caja. */
export interface ClientePOS {
  nitter: string;
  tipnit: TipoDocumento;
  nombre: string;
  telefono: string;
  direccion: string;
  /** `inater = SI`: SgHermes no deja facturarle. */
  inactivo: boolean;
  /** `cupblo = B`: bloqueado por cartera, tampoco se le factura. */
  bloqueado: boolean;
}

/** Lo que la caja pide para crear un cliente. */
export interface NuevoCliente {
  tipnit: TipoDocumento;
  nitter: string;
  nombres: string;
  apellidos: string;
  razsoc: string;
  telter: string;
  dirter: string;
  email: string;
}

interface FilaTercero {
  nitter?: string | null;
  tipnit?: string | null;
  nomcom?: string | null;
  razsoc?: string | null;
  nomter?: string | null;
  nomter2?: string | null;
  apeter?: string | null;
  apeter2?: string | null;
  dirter?: string | null;
  telter?: string | null;
  cupblo?: string | null;
  inater?: string | null;
}

function nombreDe(fila: FilaTercero): string {
  return (
    fila.nomcom?.trim() ||
    fila.razsoc?.trim() ||
    [fila.nomter, fila.nomter2, fila.apeter, fila.apeter2]
      .map((parte) => parte?.trim())
      .filter(Boolean)
      .join(" ") ||
    "SIN NOMBRE"
  );
}

export function aClientePOS(fila: FilaTercero): ClientePOS {
  return {
    nitter: String(fila.nitter ?? "").trim(),
    tipnit: normalizarTipnit(fila.tipnit),
    nombre: nombreDe(fila),
    telefono: fila.telter?.trim() ?? "",
    direccion: fila.dirter?.trim() ?? "",
    inactivo: (fila.inater ?? "").trim().toUpperCase() === "SI",
    bloqueado: (fila.cupblo ?? "").trim().toUpperCase() === "B",
  };
}

/** El cliente elegido, en el formato del carrito (`customer.nit` es el tercero). */
export function clienteParaVenta(cliente: ClientePOS): Customer {
  return {
    id: cliente.nitter,
    nit: cliente.nitter,
    tipnit: cliente.tipnit,
    name: cliente.nombre,
    phone: cliente.telefono,
    address: cliente.direccion,
  };
}

function rutaInexistente(status: number): boolean {
  return status === 404 || status === 405;
}

export async function buscarClientes(
  consulta: string,
  signal?: AbortSignal,
): Promise<ClientePOS[]> {
  const texto = consulta.trim();
  if (!texto) return [];
  const resp = await apiFetch(
    `/api/pos/customers?search=${encodeURIComponent(texto)}&limit=8`,
    { signal },
  );
  if (rutaInexistente(resp.status)) {
    const filas = await listTerceros({ search: texto, limit: 8 });
    return (filas ?? []).map(aClientePOS);
  }
  const body: unknown = await resp.json().catch(() => null);
  if (!resp.ok) throw toErpApiError(resp.status, body);
  return Array.isArray(body) ? body.map((fila) => aClientePOS(fila as FilaTercero)) : [];
}

/** Campos de Maestros → campos del formulario de la caja. */
const CAMPOS_CAJA: Record<string, string> = {
  nomter: "nombres",
  apeter: "apellidos",
  emails: "email",
};

function separar(texto: string): [string, string] {
  const [primera = "", ...resto] = texto.trim().split(/\s+/);
  return [primera.slice(0, 30), resto.join(" ").slice(0, 30)];
}

async function crearPorMaestros(
  datos: NuevoCliente,
  idempotencyKey: string,
): Promise<ClientePOS> {
  const [nomter, nomter2] = separar(datos.nombres);
  const [apeter, apeter2] = separar(datos.apellidos);
  try {
    const creado = await createTercero(
      {
        nitter: datos.nitter,
        tipnit: datos.tipnit,
        digter: datos.tipnit === TIPNIT_NIT ? nitVerificationDigit(datos.nitter) : "",
        perjur: datos.razsoc.trim() ? "S" : "N",
        ...(nomter ? { nomter } : {}),
        ...(nomter2 ? { nomter2 } : {}),
        ...(apeter ? { apeter } : {}),
        ...(apeter2 ? { apeter2 } : {}),
        ...(datos.razsoc.trim() ? { razsoc: datos.razsoc.trim() } : {}),
        dirter: datos.dirter,
        telter: datos.telter,
        cupblo: "R",
        inater: "NO",
        emails: datos.email.trim() ? [datos.email.trim()] : [],
      },
      idempotencyKey,
    );
    return aClientePOS(creado);
  } catch (err) {
    if (err instanceof ErpApiError) {
      const fields: Record<string, string> = {};
      for (const [campo, mensaje] of Object.entries(err.fields)) {
        fields[CAMPOS_CAJA[campo] ?? campo] = mensaje;
      }
      throw new ErpApiError(err.status, {
        message:
          err.status === 403
            ? "Tu usuario no puede crear clientes todavía. Intenta en unos minutos o pide a un administrador."
            : err.message,
        fields,
        code: err.code,
        conflictField: err.conflictField,
      });
    }
    throw err;
  }
}

export async function crearCliente(
  datos: NuevoCliente,
  idempotencyKey: string,
): Promise<ClientePOS> {
  const resp = await apiFetch("/api/pos/customers", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({
      ...datos,
      email: datos.email.trim() || null,
    }),
  });
  if (rutaInexistente(resp.status)) return crearPorMaestros(datos, idempotencyKey);
  const body: unknown = await resp.json().catch(() => null);
  if (!resp.ok) throw toErpApiError(resp.status, body);
  return aClientePOS(body as FilaTercero);
}

/** Validación local del alta (el backend sigue siendo la autoridad). */
export function validarNuevoCliente(datos: NuevoCliente): Record<string, string> {
  const errores: Record<string, string> = {};
  const nitter = datos.nitter.trim();
  if (!/^\d{3,15}$/.test(nitter)) {
    errores.nitter = "Sólo números, de 3 a 15 dígitos";
  }
  if (datos.tipnit === TIPNIT_NIT) {
    if (!datos.razsoc.trim() && !datos.nombres.trim()) {
      errores.razsoc = "Escribe la razón social";
    }
  } else if (!datos.nombres.trim()) {
    errores.nombres = "Escribe el nombre";
  }
  if (!datos.telter.trim()) errores.telter = "SgHermes pide un teléfono";
  if (!datos.dirter.trim()) errores.dirter = "SgHermes pide una dirección";
  const email = datos.email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errores.email = "Correo no válido";
  }
  return errores;
}
