import { expect, test } from "bun:test";
import { mp4Clock, savedVideoAdjustment } from "../src/openduet/multiagent/creative-video-delivery";

function box(type: string, contents: Buffer) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + contents.length);
  header.write(type, 4, "ascii");
  return Buffer.concat([header, contents]);
}

test("reads the precise MP4 movie duration and refuses malformed metadata", () => {
  const header = Buffer.alloc(20);
  header.writeUInt32BE(1000, 12);
  header.writeUInt32BE(3042, 16);
  const original = Buffer.concat([box("ftyp", Buffer.from("isom")), box("moov", box("mvhd", header))]);
  expect(mp4Clock(original)).toEqual({ scale: 1000, ticks: 3042n });
  expect(mp4Clock(original.subarray(0, original.length - 3))).toBeUndefined();
  header.writeUInt32BE(3000, 16);
  const adjusted = Buffer.concat([box("ftyp", Buffer.from("isom")), box("moov", box("mvhd", header))]);
  expect(mp4Clock(adjusted)).toEqual({ scale: 1000, ticks: 3000n });
});

test("the saved video request binds one workflow and cannot start a new generation", () => {
  const id = "cccffd60-c595-4d1d-9704-6520ffcbb0db";
  expect(savedVideoAdjustment("Ajusta la duración del MP4 guardado con el recibo del flujo " + id)).toBe(id);
  expect(savedVideoAdjustment("Genera un video de 3 segundos para " + id)).toBeUndefined();
  expect(savedVideoAdjustment("Ajusta la duración del MP4 guardado sin una referencia válida")).toBeUndefined();
  expect(savedVideoAdjustment("Verifica la duración del video guardado " + id + " y " + crypto.randomUUID())).toBeUndefined();
});
