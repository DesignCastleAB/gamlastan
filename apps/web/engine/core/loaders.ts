import type { WebGLRenderer } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

/** One Basis transcoder and worker pool per renderer. Individual systems
 * own their models and textures. Only the engine releases the shared pool. */
const loaders = new WeakMap<WebGLRenderer, { textures: KTX2Loader; models: GLTFLoader }>();

export function loadersFor(renderer: WebGLRenderer) {
  let pair = loaders.get(renderer);
  if (!pair) {
    const textures = new KTX2Loader().setTranscoderPath("/basis/").detectSupport(renderer);
    const models = new GLTFLoader().setKTX2Loader(textures).setMeshoptDecoder(MeshoptDecoder);
    pair = { textures, models };
    loaders.set(renderer, pair);
  }
  return pair;
}

export function disposeLoaders(renderer: WebGLRenderer) {
  loaders.get(renderer)?.textures.dispose();
  loaders.delete(renderer);
}
