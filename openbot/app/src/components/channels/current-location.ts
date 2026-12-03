import type { LocationFailure } from "@openbot/shared/location-permission";

const positionQuestion = /\b(?:donde (?:estoy|me encuentro|ando|nos encontramos|estamos)|where (?:am i|are we))\b|^(?:openduet[ ,]+)?(?:(?:mi|nuestra) ubicacion(?: actual)?|ubicame|localizame)[.!? ]*$/;
const positionAction = /\b(?:usa|usar|utiliza|utilizar|detecta|determina|obten|obtener|consulta|dime|muestra|comparte|cual es|toma|localiza|ubica|use|find|detect|get|show|what is)\b.{0,45}\b(?:mi (?:ubicacion|posicion|localizacion)(?: actual)?|nuestra (?:ubicacion|posicion)|my (?:current )?(?:location|position))\b/;
const currentPoint = /\b(?:desde aqui|desde donde (?:estoy|me encuentro|estamos)|desde (?:mi|nuestra) (?:ubicacion|posicion)|desde mi punto actual|cerca de (?:mi|donde estoy)|cerca de (?:mi|nuestra) ubicacion|aqui cerca|(?:from|near) (?:here|me|where i am|my (?:current )?location))\b/;
const travelQuestion = /\b(?:como (?:llego|llegar|podemos llegar|me traslado|puedo llegar|puedo ir)|llevame|guiame|(?:ruta|indicaciones|camino|tiempo de traslado|trayecto) (?:para (?:llegar|ir|trasladarme) )?(?:a|al|hacia|hasta)|cuanto(?: tiempo)? (?:me )?(?:tardo|tardaria|hago) (?:en (?:llegar|ir)|a|al|hasta)|how (?:do i|can i) get to|directions to|route to|take me to)\b/;
const explicitOrigin = /\b(?:desde|saliendo de[l]?|partiendo de[l]?|a partir de[l]?|from|estoy en|me encuentro en)\s+\S|\b(?:ruta|trayecto|viaje|llego|llegar|tardo|tardaria|directions)\s+(?:entre|de[l]?|between)\s+\S|\borigen\s*[:=]/;
const explanation = /\b(?:si te (?:pregunto|pido)|cuando (?:te |se )?(?:pregunt|pida|solicit)|como funciona|como (?:se|puedo) (?:activar|permi|configur|compartir|bloquear|desactivar)|(?:revoca|borra|elimina|deja de|desactiva|deniega|bloquea|no (?:uses|accedas|compartas))\b)/;

export function needsCurrentLocation(message: string): boolean {
  const request = message.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (explanation.test(request)) return false;
  if (positionQuestion.test(request) || positionAction.test(request) || currentPoint.test(request)) return true;
  return travelQuestion.test(request) && !explicitOrigin.test(request);
}

export type LocationResult = { location: string } | { failure: LocationFailure };

export function readCurrentLocation(): Promise<LocationResult> {
  return new Promise((resolve) => {
    if (!globalThis.isSecureContext || !navigator.geolocation) {
      resolve({ failure: "unavailable" });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords: { latitude, longitude, accuracy } }) => {
        if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
            !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
            !Number.isFinite(accuracy) || accuracy < 0) {
          resolve({ failure: "unavailable" });
          return;
        }
        resolve({ location: `Ubicación actual compartida para esta consulta (latitud, longitud) ${latitude.toFixed(5)}, ${longitude.toFixed(5)}. Precisión estimada de ${Math.max(1, Math.ceil(accuracy))} m.` });
      },
      (error) => resolve({ failure: error.code === 1 ? "denied" : "unavailable" }),
      { maximumAge: 0, timeout: 10_000 },
    );
  });
}

