import { expect, test } from "bun:test";
import { needsCurrentLocation } from "./current-location";

test.each([
  "¿Dónde estoy?",
  "¿En dónde nos encontramos?",
  "Mi ubicación actual",
  "Usa mi ubicación actual",
  "Calcula la ruta desde aquí al aeropuerto de Querétaro",
  "¿Cómo llego al aeropuerto de Querétaro?",
  "Calcula la ruta para trasladarme al aeropuerto",
  "¿Cuánto tardo al aeropuerto?",
  "Calcula el tiempo de traslado al aeropuerto",
  "Busca una gasolinera cerca de mí",
  "Find directions to the airport",
])("asks before reading the device for %s", (message) => {
  expect(needsCurrentLocation(message)).toBe(true);
});

test.each([
  "¿Dónde está el aeropuerto de Querétaro?",
  "¿Cómo llego de Juriquilla al aeropuerto?",
  "¿Cuánto tardo en llegar desde Juriquilla al aeropuerto?",
  "Comparar rutas desde 20.594, -100.393 hasta QRO",
  "Calcula la ruta del Jardín Zenea al aeropuerto",
  "Estoy en el Jardín Zenea. ¿Cómo llego al aeropuerto?",
  "Calcula la ruta saliendo del Jardín Zenea hacia el aeropuerto",
  "No uses mi ubicación para calcular la ruta al aeropuerto",
  "¿Cómo funciona el permiso de mi ubicación?",
  "Dime cómo calcular rutas con tráfico en OpenDuet",
  "¿Cuánto tardo en preparar una presentación?",
])("does not request the device position for %s", (message) => {
  expect(needsCurrentLocation(message)).toBe(false);
});
