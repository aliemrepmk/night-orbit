import { CONFIG } from '../config';
import type { AirSupport, JetPass } from '../gunship/AirSupport';
import { Vector3 } from 'three';

/** Where the kill cam is and what it looks at (M11 Phase E). */
export interface KillCamPose {
  readonly position: Vector3;
  readonly target: Vector3;
  readonly fovDeg: number;
  /** e.g. `HAMMER 1-1 · GUN CAM`. */
  readonly label: string;
}

/**
 * The kill cam (M11 Phase E, PLAN.md §10 M11): while a strike jet is drawn (from its entry until
 * it flies off, `AirSupport.jetPosition`), a camera under it tracks the strike's aim point,
 * so the run and its impacts are in frame the whole pass. With two jets up, the latest call wins.
 * Pure (no renderer): returns null when no jet is in the air.
 */
export function killCamPose(
  air: AirSupport,
  groundAt: (x: number, z: number) => number,
  cfg = CONFIG.killCam,
): KillCamPose | null {
  let jet: JetPass | null = null;
  const at = new Vector3();
  for (const j of air.jets) {
    if (!air.jetPosition(j, groundAt(j.x, j.z), at)) continue;
    if (!jet || j.t0 > jet.t0) jet = j;
  }
  if (!jet) return null;
  const position = air.jetPosition(jet, groundAt(jet.x, jet.z), new Vector3())!;
  position.y -= cfg.below;
  const target = new Vector3(jet.x, groundAt(jet.x, jet.z), jet.z);
  const bomb = jet.strike.id === 'bomb';
  return {
    position,
    target,
    fovDeg: bomb ? cfg.fovBomb : cfg.fovGunrun,
    label: `${jet.strike.callsign} · ${bomb ? 'POD' : 'GUN CAM'}`,
  };
}
