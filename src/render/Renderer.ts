import {
  Color,
  HalfFloatType,
  Scene,
  Vector2,
  WebGLRenderTarget,
  WebGLRenderer,
  type PerspectiveCamera,
} from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { CONFIG } from '../config';
import { GpuTimer } from './GpuTimer';
import { renderPixelRatio } from './pixelRatio';
import { ThermalMaterial } from './ThermalMaterial';
import { ThermalPass, type ThermalFrame } from './ThermalPass';

/**
 * Owns the WebGL renderer, the scene and the sensor post-processing chain:
 * scene (raw heat or NV light, half-float) → bloom → ThermalPass (sensor image) → screen.
 * There are no three.js lights or fog: every object uses ThermalMaterial, which outputs the
 * active sensor's value directly.
 */
export class Renderer {
  readonly webgl: WebGLRenderer;
  readonly scene = new Scene();
  private readonly composer: EffectComposer;
  private readonly thermal = new ThermalPass();
  private readonly mainPass: RenderPass;
  /** The kill cam (M11 Phase E): the same scene from a second camera, into a corner window. */
  private readonly insetComposer: EffectComposer;
  private readonly insetPass: RenderPass;
  private readonly insetThermal = new ThermalPass();
  private readonly gpuTimer: GpuTimer;
  private readonly background = new Color();

  constructor(canvas: HTMLCanvasElement, camera: PerspectiveCamera) {
    const t = CONFIG.thermal;
    const r = CONFIG.render;
    // The canvas itself only receives the final full-screen pass, so it needs no antialiasing.
    this.webgl = new WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
    });
    this.webgl.setPixelRatio(renderPixelRatio(window.devicePixelRatio, 1));
    // Several passes render per frame; count them all for the F1 stats.
    this.webgl.info.autoReset = false;
    this.gpuTimer = new GpuTimer(this.webgl.getContext() as WebGL2RenderingContext);

    // Values are stored linearly; setScalar writes the raw value (no color-space conversion).
    this.scene.background = this.background;

    const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: r.msaaSamples });
    this.composer = new EffectComposer(this.webgl, target);
    this.mainPass = new RenderPass(this.scene, camera);
    this.composer.addPass(this.mainPass);
    this.composer.addPass(
      new UnrealBloomPass(new Vector2(1, 1), t.bloom.strength, t.bloom.radius, t.bloom.threshold),
    );
    this.composer.addPass(this.thermal);

    // The kill cam: no MSAA and no bloom (a small window; the sensor look comes from the pass).
    const k = CONFIG.killCam;
    this.insetComposer = new EffectComposer(
      this.webgl,
      new WebGLRenderTarget(1, 1, { type: HalfFloatType }),
    );
    this.insetPass = new RenderPass(this.scene, camera);
    this.insetComposer.addPass(this.insetPass);
    this.insetComposer.addPass(this.insetThermal);
    this.insetComposer.setSize(k.width, k.height);
  }

  private width = 1;
  private height = 1;

  /** The RENDER RESOLUTION setting (M10): re-sizes every pass at the new pixel ratio. */
  setRenderScale(scale: number): void {
    const ratio = renderPixelRatio(window.devicePixelRatio, scale);
    if (ratio === this.webgl.getPixelRatio()) return;
    this.webgl.setPixelRatio(ratio);
    this.setSize(this.width, this.height);
  }

  setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const ratio = this.webgl.getPixelRatio();
    this.webgl.setSize(width, height, false);
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(width, height);
    this.thermal.setPixelRatio(ratio);
    this.insetComposer.setPixelRatio(ratio);
    this.insetComposer.setSize(CONFIG.killCam.width, CONFIG.killCam.height);
    this.insetThermal.setPixelRatio(ratio);
  }

  /**
   * One frame. With `inset` (the kill cam, M11 Phase E) a second camera is drawn into the
   * corner window; `swap` puts it full screen and the sensor in the corner instead.
   */
  render(
    frame: ThermalFrame,
    inset: { camera: PerspectiveCamera; sensor: PerspectiveCamera; swap: boolean } | null = null,
  ): void {
    this.webgl.info.reset();
    const nv = frame.mode === 'nv';
    ThermalMaterial.setNightVision(nv);
    this.background.setScalar(nv ? CONFIG.nightVision.skyBackground : CONFIG.thermal.skyHeat);
    this.thermal.setFrame(frame);
    this.gpuTimer.begin();
    if (!inset) {
      this.mainPass.camera = this.sensorCamera ?? this.mainPass.camera;
      this.composer.render();
    } else {
      this.sensorCamera = inset.sensor;
      const main = inset.swap ? inset.camera : inset.sensor;
      const corner = inset.swap ? inset.sensor : inset.camera;
      const k = CONFIG.killCam;
      this.mainPass.camera = main;
      withAspect(main, this.width / this.height, () => this.composer.render());
      // The corner window: the composer's last pass draws to the screen inside this viewport.
      const x = this.width - k.right - k.width;
      const y = k.bottom; // WebGL viewports count from the bottom edge
      this.insetPass.camera = corner;
      this.insetThermal.setFrame({ ...frame, whiteout: 0, staticAmount: 0 });
      this.webgl.setViewport(x, y, k.width, k.height);
      this.webgl.setScissor(x, y, k.width, k.height);
      this.webgl.setScissorTest(true);
      withAspect(corner, k.width / k.height, () => this.insetComposer.render());
      this.webgl.setScissorTest(false);
      this.webgl.setViewport(0, 0, this.width, this.height);
    }
    this.gpuTimer.end();
  }

  /** The sensor camera (restored to the main pass once the kill cam ends). */
  private sensorCamera: PerspectiveCamera | null = null;

  get drawCalls(): number {
    return this.webgl.info.render.calls;
  }

  get triangles(): number {
    return this.webgl.info.render.triangles;
  }

  /** Smoothed GPU time per frame in ms, or null if the browser doesn't expose GPU timers. */
  get gpuMs(): number | null {
    return this.gpuTimer.ms;
  }
}

/** Renders with `cam` at `aspect`, then puts its own aspect back. */
function withAspect(cam: PerspectiveCamera, aspect: number, draw: () => void): void {
  const before = cam.aspect;
  if (before !== aspect) {
    cam.aspect = aspect;
    cam.updateProjectionMatrix();
  }
  draw();
  if (before !== aspect) {
    cam.aspect = before;
    cam.updateProjectionMatrix();
  }
}
