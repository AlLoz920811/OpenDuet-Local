export const locationFailureMessages = {
  denied: "No se pudo completar la tarea porque se denegó o revocó el permiso de ubicación.",
  unavailable: "No se pudo completar la tarea porque el navegador no pudo obtener tu ubicación.",
} as const;

export type LocationFailure = keyof typeof locationFailureMessages;
