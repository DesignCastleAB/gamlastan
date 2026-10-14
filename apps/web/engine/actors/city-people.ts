import * as THREE from "three";
import type { System } from "../core/system";
import { isRoad, type CityData } from "../city/osm-city";
import { walkHeight, type HeightAt } from "../city/walk-height";
import { Characters } from "./characters";

type XZ = [number, number];

/**
 * The street crowd: passers-by walking the lanes and squares of Gamla Stan,
 * so the city is not empty when nobody else is online.
 *
 * The streets from OpenStreetMap (world/gamla-stan.json) are joined into a
 * graph — a node wherever two of them share a point — and each passer-by
 * walks it edge to edge, choosing a way on at every corner, keeping to one
 * side of a lane and to the pavement of a road. Now and then one stops for a
 * moment, as people do, then walks on. Nothing is planned further than the
 * next corner, and nothing here allocates per frame.
 *
 * They are drawn by the baked characters (actors/characters.ts): one
 * instanced draw per character part for the whole crowd, within `NEAR`
 * metres of the camera; beyond that they keep walking unseen.
 */

/** nearer than this a passer-by is drawn; further, it only walks */
const NEAR = 190;
const WALK_MIN = 1.05;
const WALK_MAX = 1.55;
/** two street points this close are one corner */
const JOIN = 1.5;
/** how often, per second, a walking passer-by decides to stop for a moment, and for how long */
const PAUSE_RATE = 0.02;
const PAUSE_MIN = 2;
const PAUSE_MAX = 7;
const TURN_RATE = 6;

interface Edge {
  a: number;
  b: number;
  /** half the street's width a person may use, metres from the middle */
  side: number;
  /** a road: people keep to its pavement, not the carriageway */
  road: boolean;
  length: number;
}

interface Node {
  x: number;
  z: number;
  edges: number[];
}

/** the per-person numbers, a slot of `STRIDE` each, in one typed array (no boxed doubles per frame) */
const F = { x: 0, z: 1, heading: 2, speed: 3, edge: 4, along: 5, dir: 6, lane: 7, t: 8, pause: 9, look: 10, scale: 11 } as const;
const STRIDE = 12;

export class Crowd implements System {
  readonly root = new THREE.Group();
  readonly characters: Characters;
  readonly heightAt: HeightAt;
  private readonly nodes: Node[] = [];
  private readonly edges: Edge[] = [];
  private readonly st: Float64Array;
  private readonly n: number;
  private readonly p = new THREE.Vector3();
  private readonly cam = new THREE.Vector3();
  private seed = 1;

  constructor(renderer: THREE.WebGLRenderer, data: CityData, private readonly camera: THREE.Camera, count: number, prepare: (m: THREE.Material) => void) {
    this.root.name = "crowd";
    this.heightAt = walkHeight(data);
    this.graph(data);
    this.characters = new Characters(renderer, prepare);
    this.root.add(this.characters.root);
    this.n = this.edges.length ? Math.max(0, Math.floor(count)) : 0;
    this.st = new Float64Array(this.n * STRIDE);
    for (let i = 0; i < this.n; i++) this.spawn(i);
    void this.characters.load();
  }

  /** how many passers-by there are */
  get count() {
    return this.n;
  }

  private rand() {
    // a small LCG: the crowd is the same every load, so a capture is repeatable
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** The streets as a graph: a node at every point, shared where streets meet. */
  private graph(data: CityData) {
    const cells = new Map<string, number[]>();
    const nodeAt = (x: number, z: number) => {
      const cx = Math.floor(x / JOIN);
      const cz = Math.floor(z / JOIN);
      for (let ix = cx - 1; ix <= cx + 1; ix++)
        for (let iz = cz - 1; iz <= cz + 1; iz++)
          for (const i of cells.get(`${ix},${iz}`) ?? []) {
            const n = this.nodes[i]!;
            if (Math.hypot(n.x - x, n.z - z) <= JOIN) return i;
          }
      const i = this.nodes.push({ x, z, edges: [] }) - 1;
      const key = `${cx},${cz}`;
      (cells.get(key) ?? cells.set(key, []).get(key)!).push(i);
      return i;
    };
    for (const s of data.streets) {
      if (s.points.length < 2) continue;
      const road = isRoad(s);
      const side = road ? Math.max(0.8, s.width / 2 - 0.9) : Math.min(1.6, Math.max(0.3, s.width / 2 - 0.5));
      let prev = nodeAt(s.points[0]![0], s.points[0]![1]);
      for (let i = 1; i < s.points.length; i++) {
        const [x, z] = s.points[i]!;
        const cur = nodeAt(x, z);
        if (cur === prev) continue;
        const a = this.nodes[prev]!;
        const b = this.nodes[cur]!;
        const e = this.edges.push({ a: prev, b: cur, side, road, length: Math.hypot(b.x - a.x, b.z - a.z) }) - 1;
        a.edges.push(e);
        b.edges.push(e);
        prev = cur;
      }
    }
  }

  /** Put passer-by `i` somewhere on the streets, at random, weighted by the streets' length. */
  private spawn(i: number) {
    const o = i * STRIDE;
    const st = this.st;
    let total = 0;
    for (const e of this.edges) total += e.length;
    let pick = this.rand() * total;
    let edge = 0;
    for (let k = 0; k < this.edges.length; k++) {
      pick -= this.edges[k]!.length;
      if (pick <= 0) {
        edge = k;
        break;
      }
    }
    st[o + F.edge] = edge;
    st[o + F.along] = this.rand() * this.edges[edge]!.length;
    st[o + F.dir] = this.rand() < 0.5 ? 1 : -1;
    st[o + F.lane] = this.rand() * 2 - 1;
    st[o + F.speed] = WALK_MIN + this.rand() * (WALK_MAX - WALK_MIN);
    st[o + F.t] = this.rand() * 10;
    st[o + F.pause] = 0;
    st[o + F.look] = Math.floor(this.rand() * 1000);
    st[o + F.scale] = 0.94 + this.rand() * 0.1;
    this.place(o);
    const e = this.edges[edge]!;
    const a = this.nodes[e.a]!;
    const b = this.nodes[e.b]!;
    st[o + F.heading] = Math.atan2((b.x - a.x) * st[o + F.dir]!, (b.z - a.z) * st[o + F.dir]!);
  }

  /** the passer-by's (x, z) from its edge, how far along it and its lane */
  private place(o: number) {
    const st = this.st;
    const e = this.edges[st[o + F.edge]!]!;
    const a = this.nodes[e.a]!;
    const b = this.nodes[e.b]!;
    const u = e.length > 0 ? st[o + F.along]! / e.length : 0;
    const dx = (b.x - a.x) / (e.length || 1);
    const dz = (b.z - a.z) / (e.length || 1);
    // on a road, the lane is one pavement or the other; in a lane, anywhere across it
    const lane = e.road ? Math.sign(st[o + F.lane]!) || 1 : st[o + F.lane]!;
    const off = lane * e.side;
    st[o + F.x] = a.x + dx * u * e.length + -dz * off;
    st[o + F.z] = a.z + dz * u * e.length + dx * off;
  }

  /** At a corner: the next edge on, by chance, not straight back unless there is no other. */
  private turn(o: number, atNode: number, from: number) {
    const st = this.st;
    const node = this.nodes[atNode]!;
    let next = from;
    if (node.edges.length > 1) {
      const k = Math.floor(this.rand() * (node.edges.length - 1));
      let seen = 0;
      for (const e of node.edges) {
        if (e === from) continue;
        if (seen++ === k) {
          next = e;
          break;
        }
      }
    }
    const e = this.edges[next]!;
    st[o + F.edge] = next;
    if (e.a === atNode) {
      st[o + F.dir] = 1;
      st[o + F.along] = 0;
    } else {
      st[o + F.dir] = -1;
      st[o + F.along] = e.length;
    }
    // which side it keeps to is kept, as far as the new street allows
  }

  update(dtMs: number) {
    const dt = Math.min(0.1, dtMs / 1000);
    const st = this.st;
    const chars = this.characters.ready ? this.characters : null;
    chars?.begin();
    this.camera.getWorldPosition(this.cam);
    for (let i = 0; i < this.n; i++) {
      const o = i * STRIDE;
      let walking = st[o + F.pause]! <= 0;
      if (walking) {
        if (this.rand() < PAUSE_RATE * dt) {
          st[o + F.pause] = PAUSE_MIN + this.rand() * (PAUSE_MAX - PAUSE_MIN);
          st[o + F.t] = 0;
          walking = false;
        }
      } else st[o + F.pause] = st[o + F.pause]! - dt;
      if (walking) {
        const step = st[o + F.speed]! * dt;
        const e = this.edges[st[o + F.edge]!]!;
        let along = st[o + F.along]! + step * st[o + F.dir]!;
        if (along >= e.length || along <= 0) this.turn(o, along >= e.length ? e.b : e.a, st[o + F.edge]!);
        else st[o + F.along] = along;
        st[o + F.t] = st[o + F.t]! + step;
        const px = st[o + F.x]!;
        const pz = st[o + F.z]!;
        this.place(o);
        const mx = st[o + F.x]! - px;
        const mz = st[o + F.z]! - pz;
        if (mx * mx + mz * mz > 1e-8) {
          const want = Math.atan2(mx, mz);
          let d = want - st[o + F.heading]!;
          d = Math.atan2(Math.sin(d), Math.cos(d));
          st[o + F.heading] = st[o + F.heading]! + d * Math.min(1, TURN_RATE * dt);
        }
      } else st[o + F.t] = st[o + F.t]! + dt;
      if (!chars) continue;
      const x = st[o + F.x]!;
      const z = st[o + F.z]!;
      this.p.set(x, this.heightAt(x, z), z);
      if (this.cam.distanceTo(this.p) > NEAR) continue;
      chars.put(st[o + F.look]!, this.p, st[o + F.heading]!, st[o + F.scale]!, walking, st[o + F.t]!, 0);
    }
    chars?.commit();
  }

  /** is anyone of the crowd within `r` metres of (x, z)? (the walker shows its name among company) */
  anyoneNear(x: number, z: number, r: number): boolean {
    const st = this.st;
    for (let i = 0; i < this.n; i++) {
      const o = i * STRIDE;
      const dx = st[o + F.x]! - x;
      const dz = st[o + F.z]! - z;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  /** every passer-by's position and heading, for the capture scripts */
  list(): { x: number; y: number; z: number; heading: number; walking: boolean }[] {
    const out = [];
    for (let i = 0; i < this.n; i++) {
      const o = i * STRIDE;
      const x = this.st[o + F.x]!;
      const z = this.st[o + F.z]!;
      out.push({ x, y: this.heightAt(x, z), z, heading: this.st[o + F.heading]!, walking: this.st[o + F.pause]! <= 0 });
    }
    return out;
  }

  dispose() {
    this.characters.dispose();
  }
}

export type { XZ };
