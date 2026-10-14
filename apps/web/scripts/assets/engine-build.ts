/**
 * `pnpm assets:engine` — turn generated art into what the new engine ships.
 *
 * Input: `assets-src/generated/<name>.glb`, each with a sidecar
 * `<name>.json` written by the Blender generator that made it
 * (`blender/kit/*.py`): its class, author, licence and source script.
 *
 * Output: `public/engine/<name>.glb` and `public/engine/manifest.json`.
 *
 * What is done to each, in order:
 *   1. dedup + prune + weld, so shared parts are shared and nothing unused ships;
 *   2. textures capped by class (hero 2k, everything else 1k) and encoded to
 *      KTX2 with `basisu` (brew install basis_universal) — UASTC for normal
 *      and ORM maps, which ETC1S would smear, and ETC1S for colour, which it
 *      compresses four to six times smaller;
 *   3. meshopt compression with quantised attributes.
 *
 * The budget itself is enforced by `assets:engine-audit`, not here: this
 * script makes the smallest file it can, and the audit decides if it is small
 * enough.
 */
import { NodeIO, PropertyType, type Document, type Texture } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRTextureBasisu } from "@gltf-transform/extensions";
import { dedup, prune, weld, reorder, quantize } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptDecoder } from "meshoptimizer";
import draco3d from "draco3dgltf";
import sharp from "sharp";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const root = resolve(__dirname, "../..");
export const GENERATED = resolve(root, "assets-src/generated");
export const ENGINE_OUT = resolve(root, "public/engine");

export type AssetClass = "kit" | "hero" | "figure" | "prop" | "player" | "vehicle" | "character";

export interface Sidecar {
  name: string;
  class: AssetClass;
  author: string;
  licence: string;
  /** the generator that made it, repo-relative */
  source: string;
  notes?: string;
}

export interface ManifestEntry extends Sidecar {
  bytes: number;
  triangles: number;
  materials: string[];
  textures: number;
}

const TEXTURE_CAP: Record<AssetClass, number> = { hero: 2048, figure: 2048, kit: 1024, prop: 1024, player: 1024, vehicle: 2048, character: 512 };

function ktxAvailable(): boolean {
  try {
    execFileSync("basisu", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Which textures carry colour (sRGB, ETC1S) and which carry data (linear, UASTC). */
function textureRoles(doc: Document): Map<Texture, "color" | "data"> {
  const roles = new Map<Texture, "color" | "data">();
  for (const m of doc.getRoot().listMaterials()) {
    for (const t of [m.getBaseColorTexture(), m.getEmissiveTexture()]) if (t) roles.set(t, "color");
    for (const t of [m.getNormalTexture(), m.getOcclusionTexture(), m.getMetallicRoughnessTexture()])
      if (t && !roles.has(t)) roles.set(t, "data");
  }
  return roles;
}

async function encodeTextures(doc: Document, cls: AssetClass): Promise<number> {
  const roles = textureRoles(doc);
  const cap = TEXTURE_CAP[cls];
  const work = mkdtempSync(join(tmpdir(), "engine-ktx-"));
  let n = 0;
  try {
    for (const tex of doc.getRoot().listTextures()) {
      const image = tex.getImage();
      if (!image || tex.getMimeType() === "image/ktx2") continue;
      const role = roles.get(tex) ?? "color";
      const png = join(work, `${n}.png`);
      const out = join(work, `${n}.ktx2`);
      await sharp(Buffer.from(image))
        .resize({ width: cap, height: cap, fit: "inside", withoutEnlargement: true })
        .ensureAlpha()
        .png()
        .toFile(png);
      const args =
        role === "color"
          ? ["-etc1s", "-srgb", "-q", "200", "-comp_level", "2", "-mip_srgb"]
          : ["-uastc", "-uastc_level", "2", "-linear", "-mip_linear", "-ktx2_zstandard_level", "18"];
      execFileSync("basisu", ["-ktx2", ...args, "-mipmap", "-file", png, "-output_file", out], { stdio: "pipe" });
      tex.setImage(new Uint8Array(readFileSync(out))).setMimeType("image/ktx2");
      const uri = tex.getURI();
      if (uri) tex.setURI(uri.replace(/\.(png|jpe?g|webp)$/i, ".ktx2"));
      n++;
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  if (n) doc.createExtension(KHRTextureBasisu).setRequired(true);
  return n;
}

function countTriangles(doc: Document): number {
  let tris = 0;
  for (const mesh of doc.getRoot().listMeshes())
    for (const p of mesh.listPrimitives()) {
      const idx = p.getIndices();
      const pos = p.getAttribute("POSITION");
      tris += Math.floor((idx ? idx.getCount() : pos?.getCount() ?? 0) / 3);
    }
  return tris;
}

export async function buildOne(io: NodeIO, name: string, withKtx: boolean): Promise<ManifestEntry> {
  const sidecar = JSON.parse(readFileSync(resolve(GENERATED, `${name}.json`), "utf8")) as Sidecar;
  const doc = await io.read(resolve(GENERATED, `${name}.glb`));

  // Materials are never deduplicated: two library materials can export with
  // identical factors, and it is their *names* the engine binds to. Leaf nodes
  // are kept: an empty `mount.*` node is an attachment point, not waste.
  await doc.transform(dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH, PropertyType.TEXTURE] }), prune({ keepLeaves: true }), weld());
  const textures = withKtx ? await encodeTextures(doc, sidecar.class) : doc.getRoot().listTextures().length;
  const triangles = countTriangles(doc);
  const materials = doc.getRoot().listMaterials().map((m) => m.getName());

  await MeshoptEncoder.ready;
  await doc.transform(reorder({ encoder: MeshoptEncoder }), quantize());
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({
    method: EXTMeshoptCompression.EncoderMethod.QUANTIZE,
  });

  const out = resolve(ENGINE_OUT, `${name}.glb`);
  await io.write(out, doc);
  return { ...sidecar, bytes: statSync(out).size, triangles, materials, textures };
}

async function main() {
  if (!existsSync(GENERATED)) {
    console.log(`[engine] nothing generated yet: ${GENERATED} does not exist`);
    return;
  }
  mkdirSync(ENGINE_OUT, { recursive: true });
  const withKtx = ktxAvailable();
  if (!withKtx) console.warn("[engine] `basisu` not on PATH: textures ship uncompressed (brew install basis_universal)");

  await MeshoptDecoder.ready;
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      "draco3d.decoder": await draco3d.createDecoderModule(),
      "meshopt.encoder": MeshoptEncoder,
      "meshopt.decoder": MeshoptDecoder,
    });

  const only = process.argv.slice(2);
  const names = readdirSync(GENERATED)
    .filter((f) => f.endsWith(".glb"))
    .map((f) => basename(f, ".glb"))
    .filter((n) => !only.length || only.includes(n))
    .sort();

  const manifestPath = resolve(ENGINE_OUT, "manifest.json");
  const manifest: Record<string, ManifestEntry> = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, "utf8"))
    : {};
  for (const name of names) {
    const entry = await buildOne(io, name, withKtx);
    manifest[name] = entry;
    console.log(
      `[engine] ${name.padEnd(24)} ${entry.class.padEnd(6)} ${(entry.bytes / 1024).toFixed(0).padStart(6)} KB  ` +
        `${entry.triangles.toLocaleString().padStart(8)} tris  ${entry.textures} tex`,
    );
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
