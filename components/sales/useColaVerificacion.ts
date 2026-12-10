"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useBankVerification } from "@/lib/api/hooks";
import {
  createBankVerification,
  esEstadoFinal,
  mensajeDeErrorDeVerificacion,
  resultadoDelJob,
  type BankCandidato,
  type BankDiagnosticoCorrida,
  type BankJob,
} from "@/lib/erp/bank";

/**
 * Cola de verificaciones bancarias de la pantalla de ventas.
 *
 * El nodo **raspa de a una**: tiene un turno de sesión con intervalo mínimo. Si
 * se disparan dos jobs a la vez, el segundo choca contra el turno y falla. Por
 * eso el frente encola: un solo job en vuelo, y el resto espera su turno con un
 * mensaje claro en vez de un error.
 *
 * El estado vive acá y no en el modal, así que cerrar la factura y abrir otra
 * no pierde el progreso: al volver, la verificación sigue donde estaba.
 */

export interface PedidoVerificacion {
  /** Clave de la factura: `${cod_clase}-${num_documento}`. */
  clave: string;
  codClase: string;
  numDocumento: string;
  fecha: string;
  valor: number;
  referencia: string;
  nombreEsperado?: string;
  /** Lo que ya está guardado en el servidor, para no re-verificar de cero. */
  verificado?: boolean;
}

export type EstadoSesion = {
  estado:
    | "en_cola"
    | "consultando"
    | "esperando_otp"
    | "resuelto"
    | "sin_coincidencia"
    | "ambiguo"
    | "fallido";
  jobId: string | null;
  paso?: string;
  pct?: number;
  error?: string;
  /** Timestamp de inicio de la verificación (`Date.now()`), para cronómetro en vivo */
  iniciadoAt?: number;
  /** Duración total de la verificación en segundos al terminar */
  duracionSegundos?: number;
  /** Resultado del job, para que el modal lo muestre sin volver a consultar. */
  candidato?: BankCandidato | null;
  candidatos?: BankCandidato[];
  /** Traza técnica del scraper del PC local (sin secretos). */
  diagnostico?: BankDiagnosticoCorrida;
  /** Fallo anterior antes de un reintento manual, para que no desaparezca al reintentar. */
  ultimoFallo?: {
    error: string;
    duracionSegundos?: number;
    diagnostico?: BankDiagnosticoCorrida;
  } | null;
};

export interface ColaVerificacion {
  /** Encola la verificación de una factura (idempotente por clave). */
  encolar: (pedido: PedidoVerificacion) => void;
  /** Coloca la verificación al inicio de la cola liberando cualquier proceso previo trabado. */
  forzarPrioridad: (pedido: PedidoVerificacion) => void;
  /** Cancela o quita de la cola una factura. */
  cancelar: (clave: string) => void;
  /** Estado de cada factura, por clave. */
  sesiones: Record<string, EstadoSesion>;
  /** Posición en la cola (1 = la que se está corriendo), `null` si no está. */
  posicion: (clave: string) => number | null;
  total: number;
  /** La que está en vuelo ahora mismo. */
  activa: PedidoVerificacion | null;
}

/** Estado del job del nodo → estado que entiende la cola. */
function estadoDeSesion(estado: BankJob["estado"]): EstadoSesion["estado"] {
  switch (estado) {
    case "en_cola":
      return "en_cola";
    case "ejecutando":
      return "consultando";
    case "esperando_otp":
      return "esperando_otp";
    case "resuelto":
      return "resuelto";
    case "sin_coincidencia":
      return "sin_coincidencia";
    case "ambiguo":
      return "ambiguo";
    default:
      return "fallido";
  }
}

export function useColaVerificacion(
  onTerminado: (pedido: PedidoVerificacion, job: BankJob) => void,
): ColaVerificacion {
  const [cola, setCola] = useState<PedidoVerificacion[]>([]);
  const [sesiones, setSesiones] = useState<Record<string, EstadoSesion>>({});
  const creandoRef = useRef<string | null>(null);
  const cerradaRef = useRef<string | null>(null);
  const terminadoRef = useRef(onTerminado);
  terminadoRef.current = onTerminado;

  const activa = cola[0] ?? null;
  const sesionActiva = activa ? sesiones[activa.clave] : undefined;

  const { data, error: pollError } = useBankVerification(sesionActiva?.jobId ?? null, {
    refreshInterval: 600,
  });

  // Sólo vale el job de ESTA sesión: el hook conserva el dato anterior entre
  // claves (keepPreviousData) y no puede filtrarse a otra factura.
  const jobActual =
    data && sesionActiva?.jobId && data.job_id === sesionActiva.jobId
      ? data
      : null;

  // Timeout de seguridad: si un job activo pasa más de 150 s (2 min 30 s, suficiente
  // para cubrir el reintento automático de 35 s del nodo tras bloqueo Imperva) sin
  // terminar, se aborta y se avanza la cola para no bloquear al resto de facturas.
  useEffect(() => {
    if (!activa) return;
    const timer = setTimeout(() => {
      setSesiones((prev) => {
        const ses = prev[activa.clave];
        const duracion = ses?.iniciadoAt
          ? Math.max(1, Math.round((Date.now() - ses.iniciadoAt) / 1000))
          : undefined;
        return {
          ...prev,
          [activa.clave]: {
            estado: "fallido",
            jobId: ses?.jobId ?? null,
            duracionSegundos: duracion,
            error:
              "La consulta tardó demasiado sin respuesta. Se liberó el turno para las siguientes facturas.",
          },
        };
      });
      setCola((prev) => prev.filter((p) => p.clave !== activa.clave));
    }, 150_000);
    return () => clearTimeout(timer);
  }, [activa?.clave, sesionActiva?.jobId]);

  // Si el sondeo del job arroja un error definitivo (nodo caído, 500, etc.),
  // no se deja trancada la cola: se marca fallido y se avanza al siguiente.
  useEffect(() => {
    if (!activa || !pollError) return;
    setSesiones((prev) => {
      const ses = prev[activa.clave];
      const duracion = ses?.iniciadoAt
        ? Math.max(1, Math.round((Date.now() - ses.iniciadoAt) / 1000))
        : undefined;
      return {
        ...prev,
        [activa.clave]: {
          estado: "fallido",
          jobId: ses?.jobId ?? null,
          duracionSegundos: duracion,
          diagnostico: ses?.diagnostico,
          ultimoFallo: ses?.ultimoFallo,
          error:
            mensajeDeErrorDeVerificacion(pollError) ??
            "Se perdió la conexión con el nodo verificador.",
        },
      };
    });
    setCola((prev) => prev.filter((p) => p.clave !== activa.clave));
  }, [activa, pollError]);

  // Arranca el job de la primera de la cola.
  useEffect(() => {
    if (!activa) return;
    const clavePedido = activa.clave;
    const sesion = sesiones[clavePedido];
    if (!sesion || sesion.jobId || creandoRef.current === clavePedido) return;
    creandoRef.current = clavePedido;
    createBankVerification({
      valor: activa.valor,
      fecha: activa.fecha,
      ...(activa.nombreEsperado ? { nombreEsperado: activa.nombreEsperado } : {}),
    })
      .then((job) => {
        setSesiones((prev) => ({
          ...prev,
          [clavePedido]: {
            estado: "consultando",
            jobId: job.job_id,
            paso: job.resultado?.progreso?.paso ?? prev[clavePedido]?.paso,
            pct:
              job.resultado?.progreso?.pct !== undefined
                ? job.resultado.progreso.pct
                : prev[clavePedido]?.pct,
            iniciadoAt: prev[clavePedido]?.iniciadoAt ?? Date.now(),
          },
        }));
      })
      .catch((error: unknown) => {
        setSesiones((prev) => ({
          ...prev,
          [clavePedido]: {
            estado: "fallido",
            jobId: null,
            error:
              mensajeDeErrorDeVerificacion(error) ??
              "No se pudo iniciar la consulta al banco.",
          },
        }));
        // Una que no arranca no puede tapar la cola: se libera el turno.
        setCola((prev) => prev.filter((p) => p.clave !== clavePedido));
      })
      .finally(() => {
        if (creandoRef.current === clavePedido) {
          creandoRef.current = null;
        }
      });
  }, [activa, sesiones]);

  // Refleja el progreso y cierra la sesión cuando el job termina.
  useEffect(() => {
    if (!activa || !jobActual) return;
    const progreso = jobActual.resultado?.progreso;
    const sesionPrevia = sesiones[activa.clave];
    const iniciadoAt =
      sesionPrevia?.iniciadoAt ??
      (jobActual.creado_en ? new Date(jobActual.creado_en).getTime() : Date.now());

    let duracionSegundos = sesionPrevia?.duracionSegundos;
    if (esEstadoFinal(jobActual.estado)) {
      if (typeof jobActual.duracion_segundos === "number") {
        duracionSegundos = jobActual.duracion_segundos;
      } else if (iniciadoAt) {
        duracionSegundos = Math.max(
          1,
          Math.round((Date.now() - iniciadoAt) / 1000),
        );
      }
    }

    setSesiones((prev) => ({
      ...prev,
      [activa.clave]: {
        estado: estadoDeSesion(jobActual.estado),
        jobId: prev[activa.clave]?.jobId ?? jobActual.job_id,
        paso: progreso?.paso ?? prev[activa.clave]?.paso,
        pct: progreso?.pct !== undefined ? progreso.pct : prev[activa.clave]?.pct,
        iniciadoAt: prev[activa.clave]?.iniciadoAt ?? iniciadoAt,
        duracionSegundos:
          duracionSegundos ?? prev[activa.clave]?.duracionSegundos,
        error:
          jobActual.estado === "fallido"
            ? (mensajeDeErrorDeVerificacion(jobActual) ??
               prev[activa.clave]?.error ??
               "La verificación falló. Vuelve a intentar.")
            : prev[activa.clave]?.error,
        candidato: resultadoDelJob(jobActual)?.candidato ?? null,
        candidatos: resultadoDelJob(jobActual)?.candidatos ?? [],
        diagnostico:
          resultadoDelJob(jobActual)?.diagnostico ??
          prev[activa.clave]?.diagnostico,
        ultimoFallo: prev[activa.clave]?.ultimoFallo ?? null,
      },
    }));
    if (
      esEstadoFinal(jobActual.estado) &&
      cerradaRef.current !== jobActual.job_id
    ) {
      cerradaRef.current = jobActual.job_id;
      terminadoRef.current(activa, jobActual);
      setCola((prev) => prev.slice(1));
    }
  }, [activa, jobActual]);

  const encolar = useCallback((pedido: PedidoVerificacion) => {
    setSesiones((prev) => {
      const existente = prev[pedido.clave];
      if (
        existente &&
        existente.estado !== "fallido" &&
        existente.estado !== "sin_coincidencia" &&
        existente.estado !== "resuelto" &&
        existente.estado !== "ambiguo"
      ) {
        return prev;
      }
      const ultimoFallo =
        existente?.estado === "fallido"
          ? {
              error: existente.error ?? "La verificación anterior falló.",
              duracionSegundos: existente.duracionSegundos,
              diagnostico: existente.diagnostico,
            }
          : (existente?.ultimoFallo ?? null);
      return {
        ...prev,
        [pedido.clave]: {
          estado: "en_cola",
          jobId: null,
          error: undefined,
          iniciadoAt: undefined,
          duracionSegundos: undefined,
          ultimoFallo,
        },
      };
    });
    setCola((prev) =>
      prev.some((p) => p.clave === pedido.clave) ? prev : [...prev, pedido],
    );
  }, []);

  const forzarPrioridad = useCallback((pedido: PedidoVerificacion) => {
    setSesiones((prev) => ({
      ...prev,
      [pedido.clave]: {
        estado: "en_cola",
        jobId: null,
        error: undefined,
        iniciadoAt: undefined,
        duracionSegundos: undefined,
      },
    }));
    setCola((prev) => [
      pedido,
      ...prev.filter((p) => p.clave !== pedido.clave),
    ]);
  }, []);

  const cancelar = useCallback((clave: string) => {
    setCola((prev) => prev.filter((p) => p.clave !== clave));
    setSesiones((prev) => {
      const next = { ...prev };
      delete next[clave];
      return next;
    });
  }, []);

  const posicion = useCallback(
    (clave: string) => {
      const indice = cola.findIndex((p) => p.clave === clave);
      return indice === -1 ? null : indice + 1;
    },
    [cola],
  );

  return { encolar, forzarPrioridad, cancelar, sesiones, posicion, total: cola.length, activa };
}
