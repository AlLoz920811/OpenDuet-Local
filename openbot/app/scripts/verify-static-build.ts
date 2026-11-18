import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

// Run after `bun run build`. Catch late bundler rewrites that would otherwise
// serve different code to browsers accepting gzip.
const directory = join(import.meta.dir, "../dist/assets");
const compressed = readdirSync(directory).filter((name) =>
  name.endsWith(".gz"),
);
if (!compressed.length)
  throw new Error("La compilación no contiene archivos comprimidos.");
for (const name of compressed) {
  const original = join(directory, name.slice(0, -3));
  if (
    !existsSync(original) ||
    !gunzipSync(readFileSync(join(directory, name))).equals(
      readFileSync(original),
    )
  ) {
    throw new Error(
      `El archivo comprimido no coincide con la compilación final: ${name}`,
    );
  }
}
console.log(`${compressed.length} archivos gzip coinciden con sus originales.`);
