import * as THREE from "three";

/**
 * Planar reflections: the town drawn a second time from under a flat mirror.
 *
 * The camera is reflected in the plane `y = level`, its near plane tipped to
 * lie on the mirror (so nothing under the water shows in it), and the scene is
 * drawn into a smaller half-float target. A surface on the plane then reads
 * the target at its own place on the screen (`matrix`), and has the town in it
 * right down to the lit windows — which neither the sky's environment map nor
 * a screen-space trace can give it: the façades a harbour mirrors are mostly
 * above the top of the screen.
 *
 * Two of them: the water's, always (render/water.ts), and the street's, only
 * in the rain (city/weathered.ts). The shadow maps are reused as they are, so
 * a mirror costs its draws and its (few) pixels, and none is drawn when the
 * camera could not see it (`Engine` says).
 */
export interface MirrorUniforms {
  uMirror: { value: THREE.Texture };
  uMirrorMatrix: { value: THREE.Matrix4 };
  uMirrorOn: { value: number };
  uMirrorY: { value: number };
}

const blank = () => {
  const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
};
export const mirrorUniforms = (): MirrorUniforms => ({ uMirror: { value: blank() }, uMirrorMatrix: { value: new THREE.Matrix4() }, uMirrorOn: { value: 0 }, uMirrorY: { value: 0 } });
/** the wet street's, shared by every ground material */
export const streetMirror = mirrorUniforms();
export const waterMirror = mirrorUniforms();

export class PlanarMirror {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly blank: THREE.Texture;
  private readonly cam = new THREE.PerspectiveCamera();
  private readonly plane = new THREE.Plane();
  private readonly clip = new THREE.Vector4();
  private readonly q = new THREE.Vector4();
  private readonly pos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly rot = new THREE.Matrix4();
  private readonly size = new THREE.Vector2();

  constructor(
    private readonly u: MirrorUniforms,
    /** share of the screen's resolution */
    private readonly scale: number,
  ) {
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.target.texture.name = "mirror";
    this.blank = u.uMirror.value;
  }

  /** No reflection this frame: whoever reads it falls back on the sky's map. */
  off() {
    this.u.uMirrorOn.value = 0;
  }

  /** Draw the scene in the mirror at `level`, without what `hide` holds. */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, level: number, hide: THREE.Object3D[]) {
    camera.updateMatrixWorld();
    this.pos.setFromMatrixPosition(camera.matrixWorld);
    if (this.pos.y <= level + 0.05) return this.off();
    renderer.getDrawingBufferSize(this.size).multiplyScalar(this.scale).floor();
    if (this.size.x !== this.target.width || this.size.y !== this.target.height) this.target.setSize(Math.max(1, this.size.x), Math.max(1, this.size.y));

    // the camera, its gaze and its up, each reflected in the plane
    const v = this.cam;
    this.rot.extractRotation(camera.matrixWorld);
    this.look.set(0, 0, -1).applyMatrix4(this.rot).add(this.pos);
    this.up.set(0, 1, 0).applyMatrix4(this.rot);
    v.position.set(this.pos.x, 2 * level - this.pos.y, this.pos.z);
    v.up.set(-this.up.x, this.up.y, -this.up.z);
    this.look.y = 2 * level - this.look.y;
    v.lookAt(this.look);
    v.near = camera.near;
    v.far = camera.far;
    v.updateMatrixWorld();
    v.projectionMatrix.copy(camera.projectionMatrix);
    this.u.uMirrorMatrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(v.projectionMatrix).multiply(v.matrixWorldInverse);
    this.u.uMirrorY.value = level;

    // the near plane laid on the mirror (Lengyel's oblique clipping), a hair above so the mirror's own edge does not leak
    this.plane.normal.set(0, 1, 0);
    this.plane.constant = -(level + 0.02);
    this.plane.applyMatrix4(v.matrixWorldInverse);
    this.clip.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const p = v.projectionMatrix.elements;
    this.q.set((Math.sign(this.clip.x) + p[8]!) / p[0]!, (Math.sign(this.clip.y) + p[9]!) / p[5]!, -1, (1 + p[10]!) / p[14]!);
    this.clip.multiplyScalar(2 / this.clip.dot(this.q));
    p[2] = this.clip.x;
    p[6] = this.clip.y;
    p[10] = this.clip.z + 1;
    p[14] = this.clip.w;
    v.projectionMatrixInverse.copy(v.projectionMatrix).invert();

    const was = hide.map((o) => o.visible);
    for (const o of hide) o.visible = false;
    // a surface may not read the target it is being drawn into
    this.u.uMirror.value = this.blank;
    this.u.uMirrorOn.value = 0;
    const auto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, v);
    renderer.setRenderTarget(before);
    renderer.shadowMap.autoUpdate = auto;
    hide.forEach((o, i) => (o.visible = was[i]!));
    this.u.uMirror.value = this.target.texture;
    this.u.uMirrorOn.value = 1;
  }

  dispose() {
    this.off();
    this.u.uMirror.value = this.blank;
    this.target.dispose();
  }
}
