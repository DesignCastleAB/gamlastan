// Copies the Draco and KTX2/Basis decoders shipped with three into public/ so the
// glTF loader can be configured for compressed assets from day one.
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const three = resolve(root, "node_modules/three/examples/jsm/libs");
const targets = [
  [resolve(three, "draco/gltf"), resolve(root, "public/draco")],
  [resolve(three, "basis"), resolve(root, "public/basis")],
];
for (const [from, to] of targets) {
  if (!existsSync(from)) {
    console.warn(`[decoders] missing ${from}`);
    continue;
  }
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true });
}
console.log("[decoders] draco + basis copied to public/");
