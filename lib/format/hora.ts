/**
 * Horas para mostrar en pantalla, en formato de 12 horas ("2:35 p. m.").
 *
 * Los backends entregan la hora como texto de 24 horas ("14:35" o
 * "14:35:07"); estas funciones sólo cambian cómo se ve, nunca el dato.
 */

const HORA_24 = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

/** Minutos desde medianoche, o `null` si el texto no es una hora válida. */
export function minutosDelDia(hora: string | null | undefined): number | null {
  const partes = HORA_24.exec((hora ?? "").trim());
  if (partes === null) return null;
  const h = Number(partes[1]);
  const m = Number(partes[2]);
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

function sufijo(hora24: number): string {
  return hora24 < 12 ? "a. m." : "p. m.";
}

function hora12(hora24: number): number {
  const h = hora24 % 12;
  return h === 0 ? 12 : h;
}

/**
 * "14:35" → "2:35 p. m.", "00:05" → "12:05 a. m.". Si el texto no es una
 * hora reconocible se devuelve tal cual, para no esconder datos raros.
 */
export function formatoHora12(hora: string | null | undefined): string {
  const minutos = minutosDelDia(hora);
  if (minutos === null) return (hora ?? "").trim();
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  return `${hora12(h)}:${String(m).padStart(2, "0")} ${sufijo(h)}`;
}

/**
 * Etiqueta de una hora entera (0–23). Con `corta` omite los minutos, para
 * ejes de gráficos: 14 → "2 p. m."; sin ella, 14 → "2:00 p. m.".
 */
export function etiquetaHora12(hora24: number, corta = false): string {
  if (!Number.isInteger(hora24) || hora24 < 0 || hora24 > 23) return String(hora24);
  return corta ? `${hora12(hora24)} ${sufijo(hora24)}` : formatoHora12(`${hora24}:00`);
}
