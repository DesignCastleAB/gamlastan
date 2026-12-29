import type { CityData } from "@engine/city/osm-city";
import { pointInPolygon } from "@engine/city/roof-kit";
import { lineOf, project } from "@engine/city/road-plan";

/** City metres, north up. The overview and its pointer hit test share this transform. */
export function overview(data: CityData, width: number, height: number) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const island of data.islands) {
    for (const [x, z] of island.outline) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, z);
      bottom = Math.max(bottom, z);
    }
  }
  const scale = Math.min((width - 16) / (right - left), (height - 16) / (bottom - top));
  const x = (left + right) / 2;
  const z = (top + bottom) / 2;
  return {
    x, z, scale,
    unproject: (u: number, v: number) => ({ x: x + (u - width / 2) / scale, z: z + (v - height / 2) / scale }),
  };
}

/** A square or garden takes precedence over a street drawn through it. */
export function placeNames(data: CityData) {
  const areas = [...data.squares, ...(data.greens ?? [])].filter(a => a.name);
  const streets = data.streets.filter(s => s.name && s.points.length > 1).map(s => lineOf(s, undefined));
  return (x: number, z: number) => {
    for (const a of areas) if (pointInPolygon(x, z, a.outline)) return a.name!;
    let nearest = Infinity;
    let name = "";
    for (const l of streets) {
      const { d } = project(l, x, z);
      if (d < nearest && d <= l.half + 3) {
        nearest = d;
        name = l.st.name!;
      }
    }
    return name || data.islands.find(i => pointInPolygon(x, z, i.outline))?.name || "Gamla Stan";
  };
}
