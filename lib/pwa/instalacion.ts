"use client";

import { useEffect, useState } from "react";
import { create } from "zustand";

/** Evento de Chrome/Edge/Samsung Internet para instalar con un toque. */
interface EventoInstalar extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type Telefono = "ios" | "android" | "otro";

const CLAVE_DESCARTADO = "app_instalar_descartado";
/** Si la persona cierra la invitación, no se repite durante un mes. */
const PAUSA_MS = 30 * 24 * 60 * 60 * 1000;

interface EstadoInstalacion {
  evento: EventoInstalar | null;
  guiaAbierta: boolean;
  abrirGuia: () => void;
  cerrarGuia: () => void;
}

export const useInstalacionStore = create<EstadoInstalacion>((set) => ({
  evento: null,
  guiaAbierta: false,
  abrirGuia: () => set({ guiaAbierta: true }),
  cerrarGuia: () => set({ guiaAbierta: false }),
}));

// El navegador avisa una sola vez y puede hacerlo antes de montar la pantalla.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    useInstalacionStore.setState({ evento: e as EventoInstalar });
  });
  window.addEventListener("appinstalled", () => {
    useInstalacionStore.setState({ evento: null, guiaAbierta: false });
  });
}

export function detectarTelefono(userAgent: string, puntosTactiles: number): Telefono {
  if (/android/i.test(userAgent)) return "android";
  if (/iphone|ipad|ipod/i.test(userAgent)) return "ios";
  // El iPad se presenta como Mac; lo delata la pantalla táctil.
  if (/macintosh/i.test(userAgent) && puntosTactiles > 1) return "ios";
  return "otro";
}

/** Abierta desde el ícono (sin barras del navegador). */
export function abiertaComoApp(): boolean {
  if (typeof window === "undefined") return false;
  const deIos = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return deIos || Boolean(window.matchMedia?.("(display-mode: standalone)").matches);
}

function descartadaHacePoco(): boolean {
  try {
    const cuando = Number(window.localStorage.getItem(CLAVE_DESCARTADO));
    return cuando > 0 && Date.now() - cuando < PAUSA_MS;
  } catch {
    return false;
  }
}

export interface Instalacion {
  /** Teléfono o tableta en el navegador: tiene sentido ofrecer instalarla. */
  ofrecer: boolean;
  /** Además, la persona no cerró la invitación hace poco. */
  invitar: boolean;
  telefono: Telefono;
  instalar: () => Promise<void>;
  descartar: () => void;
}

export function useInstalacion(): Instalacion {
  const evento = useInstalacionStore((s) => s.evento);
  const abrirGuia = useInstalacionStore((s) => s.abrirGuia);
  // Se decide tras montar: el servidor no conoce el teléfono.
  const [telefono, setTelefono] = useState<Telefono>("otro");
  const [enNavegador, setEnNavegador] = useState(false);
  const [descartada, setDescartada] = useState(true);

  useEffect(() => {
    setTelefono(detectarTelefono(navigator.userAgent, navigator.maxTouchPoints ?? 0));
    setEnNavegador(!abiertaComoApp());
    setDescartada(descartadaHacePoco());
  }, []);

  const ofrecer = enNavegador && telefono !== "otro";

  return {
    ofrecer,
    invitar: ofrecer && !descartada,
    telefono,
    instalar: async () => {
      if (!evento) {
        abrirGuia();
        return;
      }
      // El navegador permite usar el aviso una vez; después queda la guía.
      useInstalacionStore.setState({ evento: null });
      await evento.prompt();
    },
    descartar: () => {
      setDescartada(true);
      try {
        window.localStorage.setItem(CLAVE_DESCARTADO, String(Date.now()));
      } catch {
        // Sin almacenamiento (modo privado) se cierra sólo por esta visita.
      }
    },
  };
}
