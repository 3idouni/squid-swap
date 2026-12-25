import * as THREE from "three";
import { Water } from "three/examples/jsm/objects/Water.js";

/// The home page's open-water scene: a sea with a mirror surface under a
/// painted sky, clouds, rain, stock buoys bobbing on the swell, and
/// lightning. Drag to look around. Our own scene, built on three.js's stock
/// Water object; no textures are downloaded (the water's normal map and the
/// clouds are drawn on canvases at start).

export type Weather = "calm" | "breeze" | "rain" | "storm";
export const WEATHERS: Weather[] = ["calm", "breeze", "rain", "storm"];

type Look = {
  sunElev: number; // degrees above the horizon
  zenith: THREE.Color; // sky overhead
  horizon: THREE.Color; // sky at the horizon
  sunTint: THREE.Color;
  haze: number; // how wide the sun's glow spreads
  exposure: number; // the sea's brightness (the sky is painted as is)
  water: THREE.Color;
  distortion: number;
  waveSpeed: number;
  clouds: number; // 0..1 coverage
  cloudTint: THREE.Color;
  rain: number; // 0..1
  swell: number; // buoy and camera motion
  sunLight: number;
};
type ColorKey = "zenith" | "horizon" | "sunTint" | "water" | "cloudTint";
const COLOR_KEYS: ColorKey[] = ["zenith", "horizon", "sunTint", "water", "cloudTint"];

const look = (l: Omit<Look, ColorKey> & Record<ColorKey, number>): Look => {
  const out = { ...l } as unknown as Look;
  for (const k of COLOR_KEYS) out[k] = new THREE.Color(l[k]);
  return out;
};
const copyLook = (l: Look): Look => {
  const out = { ...l };
  for (const k of COLOR_KEYS) out[k] = l[k].clone();
  return out;
};

/// Calm and Breeze are bright on purpose (the page stays light); Rain and
/// Storm darken because the visitor asked for weather.
const LOOKS: Record<Weather, Look> = {
  calm: look({ sunElev: 34, zenith: 0x2f72bd, horizon: 0xd3e6f2, sunTint: 0xfff6e2, haze: 0.35, exposure: 0.76, water: 0x14628a, distortion: 1.8, waveSpeed: 0.55, clouds: 0.3, cloudTint: 0xffffff, rain: 0, swell: 0.3, sunLight: 2.4 }),
  breeze: look({ sunElev: 13, zenith: 0x3b78ba, horizon: 0xf0e4d1, sunTint: 0xffe2b5, haze: 0.7, exposure: 0.74, water: 0x155c80, distortion: 3.7, waveSpeed: 1, clouds: 0.56, cloudTint: 0xffffff, rain: 0, swell: 0.55, sunLight: 2.2 }),
  rain: look({ sunElev: 9, zenith: 0x5a6b78, horizon: 0xb3bdc3, sunTint: 0xdfe3e6, haze: 0.9, exposure: 0.55, water: 0x1b3a46, distortion: 4.4, waveSpeed: 1.35, clouds: 0.86, cloudTint: 0xaeb6be, rain: 0.5, swell: 0.85, sunLight: 1 }),
  storm: look({ sunElev: 5, zenith: 0x29343b, horizon: 0x6a767d, sunTint: 0xa2aab0, haze: 1, exposure: 0.42, water: 0x10262c, distortion: 6.5, waveSpeed: 1.9, clouds: 1, cloudTint: 0x69737b, rain: 1, swell: 1.35, sunLight: 0.5 }),
};

/// The sky: a gradient from horizon to zenith, the sun's disc and glow, and
/// a white wash while lightning flashes. Painted in linear colour, not
/// tone-mapped, so each weather's colours land as chosen.
function skyMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      zenith: { value: new THREE.Color() },
      horizon: { value: new THREE.Color() },
      sunTint: { value: new THREE.Color() },
      sunDir: { value: new THREE.Vector3(0, 0.2, -1) },
      haze: { value: 0.5 },
      flash: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vDir = wp.xyz - cameraPosition;
        gl_Position = projectionMatrix * viewMatrix * wp;
        gl_Position.z = gl_Position.w;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 zenith; uniform vec3 horizon; uniform vec3 sunTint; uniform vec3 sunDir;
      uniform float haze; uniform float flash;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 col = h > 0.0
          ? mix(horizon, zenith, pow(smoothstep(0.0, 0.55, h), 0.42))
          : mix(horizon, horizon * 0.55, smoothstep(0.0, -0.3, h));
        float s = max(dot(d, normalize(sunDir)), 0.0);
        col += sunTint * (pow(s, 1200.0) * 8.0 + pow(s, 64.0) * 0.4 + pow(s, 6.0) * 0.22 * haze);
        col = mix(col, vec3(0.9, 0.93, 1.0), flash * 0.55);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}
const SUN_AZIMUTH = 174; // degrees: just right of straight ahead

export type BuoySpec = { id: string; color: string; angle: number; dist: number };
export type BuoyScreen = { id: string; x: number; y: number; on: boolean; scale: number };

type Options = {
  weather: Weather;
  reduceMotion: boolean;
  mobile: boolean;
  onFrame?: (buoys: BuoyScreen[]) => void;
};

type Bolt = { group: THREE.Group; mats: THREE.MeshBasicMaterial[]; t: number; power: number };

export class Ocean {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private water: Water;
  private sky: THREE.Mesh;
  private sun = new THREE.Vector3();
  private sunLight: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private fill: THREE.DirectionalLight;
  private clouds: { sprite: THREE.Sprite; at: number }[] = [];
  private rain: THREE.LineSegments;
  private rainPos: Float32Array;
  private rainSpeed: Float32Array;
  private buoys: { id: string; group: THREE.Group; lamp: THREE.Object3D; phase: number }[] = [];
  private bolts: Bolt[] = [];
  private now: Look;
  private target: Look;
  private weather: Weather;
  private yaw = 0;
  private pitch = 0.035;
  private vYaw = 0;
  private vPitch = 0;
  private dragging = false;
  private shake = 0;
  private shakeAt = 0;
  private flash = 0;
  private nextAmbient = 3 + Math.random() * 3; // first storm strike a few seconds in
  private time = 0;
  private last = 0;
  private raf = 0;
  private visible = true;
  private dirty = true;
  private disposed = false;
  private tmp = new THREE.Vector3();
  private cloudColor = new THREE.Color();
  private io: IntersectionObserver;
  private ro: ResizeObserver;
  private textures: THREE.Texture[] = [];

  constructor(
    private canvas: HTMLCanvasElement,
    private opts: Options,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !opts.mobile, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, opts.mobile ? 1.25 : 1.75));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;

    this.weather = opts.weather;
    this.now = copyLook(LOOKS[opts.weather]);
    this.target = LOOKS[opts.weather];

    this.camera = new THREE.PerspectiveCamera(opts.mobile ? 62 : 52, 1, 0.5, 20000);
    this.camera.position.set(0, 4.2, 0);

    // Sea
    const normals = new THREE.CanvasTexture(waterNormals(256));
    normals.wrapS = normals.wrapT = THREE.RepeatWrapping;
    this.textures.push(normals);
    this.water = new Water(new THREE.PlaneGeometry(10000, 10000), {
      textureWidth: opts.mobile ? 256 : 512,
      textureHeight: opts.mobile ? 256 : 512,
      waterNormals: normals,
      sunDirection: new THREE.Vector3(),
      sunColor: 0xffffff,
      waterColor: this.now.water,
      distortionScale: this.now.distortion,
    });
    this.water.rotation.x = -Math.PI / 2;
    // The stock shader mirrors the sky almost fully at a low eye height, which
    // turns the sea into a pale sheet. Real water: a 2% base reflectance,
    // capped at 60% at grazing angles; the sea keeps its own deep colour, and
    // the sun's glitter is added on top.
    const wm = this.water.material as THREE.ShaderMaterial;
    wm.fragmentShader = patch(wm.fragmentShader, [
      ["float rf0 = 0.3;", "float rf0 = 0.02;"],
      [
        "float reflectance = rf0 + ( 1.0 - rf0 ) * pow( ( 1.0 - theta ), 5.0 );",
        "float reflectance = ( rf0 + ( 1.0 - rf0 ) * pow( ( 1.0 - theta ), 5.0 ) ) * 0.6;",
      ],
      [
        "vec3 scatter = max( 0.0, dot( surfaceNormal, eyeDirection ) ) * waterColor;",
        "vec3 scatter = ( 0.35 + 0.65 * max( 0.0, dot( surfaceNormal, eyeDirection ) ) ) * waterColor;",
      ],
      ["vec3 outgoingLight = albedo;", "vec3 outgoingLight = albedo + specularLight * 0.45;"],
    ]);
    (this.water.material as THREE.ShaderMaterial).uniforms.size.value = 2.2;
    this.scene.add(this.water);

    // Sky
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(9000, 32, 16), skyMaterial());
    this.sky.renderOrder = -1;
    this.scene.add(this.sky);

    // Light for the buoys (the water and sky light themselves).
    this.hemi = new THREE.HemisphereLight(0xdfe9f2, 0x0d3540, 1.2);
    this.sunLight = new THREE.DirectionalLight(0xfff1dc, 2);
    this.fill = new THREE.DirectionalLight(0xffffff, 1.4);
    this.fill.position.set(0, 8, 30);
    this.scene.add(this.hemi, this.sunLight, this.fill);

    // Clouds: soft sprites far out all around, faded in by coverage.
    const puffs = [0, 1, 2].map((i) => {
      const t = new THREE.CanvasTexture(cloudCanvas(i));
      t.colorSpace = THREE.SRGBColorSpace;
      this.textures.push(t);
      return t;
    });
    const count = opts.mobile ? 20 : 30;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({ map: puffs[i % 3], transparent: true, depthWrite: false, fog: false, opacity: 0, toneMapped: false });
      const sprite = new THREE.Sprite(mat);
      const az = (i / count) * Math.PI * 2 + rand(-0.12, 0.12);
      const d = rand(2600, 4600);
      const w = rand(700, 1600);
      sprite.position.set(Math.sin(az) * d, rand(420, 1150), -Math.cos(az) * d);
      sprite.scale.set(w, w * rand(0.36, 0.5), 1);
      this.scene.add(sprite);
      // The first clouds to appear sit near the sun, so even calm skies
      // have a few in view.
      const sunAz = Math.asin(Math.sin((SUN_AZIMUTH * Math.PI) / 180)); // same angle convention as `az`
      const nearSun = Math.abs(angleDiff(az, sunAz));
      this.clouds.push({ sprite, at: Math.min(0.98, rand(0, 0.9) * (0.55 + nearSun / Math.PI)) });
    }

    // Rain: falling streaks in a box that follows the camera.
    const drops = opts.mobile ? 1200 : 2600;
    this.rainPos = new Float32Array(drops * 6);
    this.rainSpeed = new Float32Array(drops);
    for (let i = 0; i < drops; i++) {
      const x = rand(-70, 70);
      const y = rand(0, 50);
      const z = rand(-90, 30);
      this.rainPos.set([x, y, z, x - 0.12, y + 1.1, z], i * 6);
      this.rainSpeed[i] = rand(26, 38);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute("position", new THREE.BufferAttribute(this.rainPos, 3));
    this.rain = new THREE.LineSegments(
      rg,
      new THREE.LineBasicMaterial({ color: 0xd4dde3, transparent: true, opacity: 0, depthWrite: false, fog: false }),
    );
    this.rain.frustumCulled = false;
    this.scene.add(this.rain);

    this.applyLook(true);

    // Drag to look. Touch keeps vertical page scroll (touch-action: pan-y),
    // so on phones a drag turns left and right.
    canvas.addEventListener("pointerdown", this.onDown);
    window.addEventListener("pointermove", this.onMove);
    window.addEventListener("pointerup", this.onUp);
    window.addEventListener("pointercancel", this.onUp);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.io = new IntersectionObserver(([e]) => {
      this.visible = e.isIntersecting;
      if (this.visible) this.loop();
    });
    this.io.observe(canvas);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.resize();
    this.last = performance.now();
    this.loop();
  }

  setWeather(w: Weather) {
    this.weather = w;
    this.target = LOOKS[w];
    this.nextAmbient = this.time + rand(2, 5);
    if (this.opts.reduceMotion) this.applyLook(true);
    this.dirty = true;
  }

  setBuoys(list: BuoySpec[]) {
    for (const b of this.buoys) {
      this.scene.remove(b.group);
      disposeTree(b.group);
    }
    this.buoys = list.map((spec, i) => {
      const { group, lamp } = buoy(spec.color);
      const a = (spec.angle * Math.PI) / 180;
      group.position.set(Math.sin(a) * spec.dist, 0, -Math.cos(a) * spec.dist);
      group.rotation.y = rand(0, Math.PI * 2);
      this.scene.add(group);
      return { id: spec.id, group, lamp, phase: i * 1.7 + rand(0, 1) };
    });
    this.dirty = true;
  }

  /// Turn the view to face a buoy (used when a label is focused by keyboard).
  face(id: string) {
    const b = this.buoys.find((x) => x.id === id);
    if (!b) return;
    const p = b.group.position;
    const want = Math.atan2(-p.x, -p.z);
    this.vYaw = angleDiff(want, this.yaw) * 0.07;
    this.dirty = true;
    this.loop();
  }

  /// A lightning strike in front of the viewer. 0.6: a swap was sent;
  /// 1: confirmed (two strokes and a longer roll of thunder).
  strike(power = 1) {
    if (this.opts.reduceMotion || this.disposed) return;
    this.bolt(power);
    if (power >= 0.9) window.setTimeout(() => !this.disposed && this.bolt(power * 0.7), 170);
    this.shakeAt = this.time + 0.45;
    this.shake = Math.max(this.shake, power);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener("pointerdown", this.onDown);
    window.removeEventListener("pointermove", this.onMove);
    window.removeEventListener("pointerup", this.onUp);
    window.removeEventListener("pointercancel", this.onUp);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.ro.disconnect();
    this.io.disconnect();
    disposeTree(this.scene);
    for (const t of this.textures) t.dispose();
    (this.water.material as THREE.ShaderMaterial).uniforms.mirrorSampler.value?.dispose?.();
    this.renderer.dispose();
  }

  // ——— internals ———

  private onVisibility = () => {
    if (!document.hidden) {
      this.last = performance.now();
      this.loop();
    }
  };

  private px = 0;
  private py = 0;
  private onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    this.dragging = true;
    this.px = e.clientX;
    this.py = e.clientY;
    this.vYaw = this.vPitch = 0;
    this.canvas.classList.add("dragging");
  };
  private onMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const dx = e.clientX - this.px;
    const dy = e.clientY - this.py;
    this.px = e.clientX;
    this.py = e.clientY;
    const k = (this.camera.fov / 52) * 0.0021;
    this.vYaw = dx * k;
    this.vPitch = e.pointerType === "touch" ? 0 : dy * k * 0.8;
    this.yaw += this.vYaw;
    this.pitch = clamp(this.pitch + this.vPitch, -0.1, 0.45);
    this.dirty = true;
    this.loop();
  };
  private onUp = () => {
    if (!this.dragging) return;
    this.dragging = false;
    this.canvas.classList.remove("dragging");
  };

  // Sized from the canvas's own box (fixed to the viewport by CSS); setSize
  // with `false` leaves that box alone, so observing it can't loop.
  private resize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
    this.loop();
  }

  private loop = () => {
    if (this.disposed || this.raf) return;
    this.raf = requestAnimationFrame(this.frame);
  };

  private frame = (ms: number) => {
    this.raf = 0;
    if (this.disposed || !this.visible || document.hidden) return;
    const dt = Math.min(0.05, (ms - this.last) / 1000);
    this.last = ms;
    const still = this.opts.reduceMotion;
    if (still && !this.dirty) return; // render on demand only
    this.dirty = false;
    if (!still) this.time += dt;

    // Weather eases toward its target over ~2 s.
    if (!still) {
      lerpLook(this.now, this.target, 1 - Math.exp(-dt * 1.4));
      this.applyLook(false);
    }

    // Look: inertia after a drag, eased to rest.
    if (!this.dragging && (Math.abs(this.vYaw) > 1e-5 || Math.abs(this.vPitch) > 1e-5)) {
      this.yaw += this.vYaw;
      this.pitch = clamp(this.pitch + this.vPitch, -0.1, 0.45);
      const f = Math.exp(-dt * 4.5);
      this.vYaw *= f;
      this.vPitch *= f;
      this.dirty = true;
    }

    const t = this.time;
    const sw = this.now.swell;
    // The camera rides the swell a little, and shakes with thunder.
    let shakeYaw = 0;
    let shakePitch = 0;
    if (this.shake > 0 && t >= this.shakeAt) {
      const k = this.shake * 0.006;
      shakeYaw = Math.sin(t * 61) * k;
      shakePitch = Math.sin(t * 47 + 1) * k * 0.7;
      this.shake = Math.max(0, this.shake - dt * 0.9);
    }
    this.camera.position.y = 4.2 + Math.sin(t * 0.55) * 0.18 * sw;
    this.camera.rotation.set(0, 0, 0);
    this.camera.rotateY(this.yaw + shakeYaw);
    this.camera.rotateX(this.pitch + shakePitch + Math.sin(t * 0.43) * 0.004 * sw);
    this.camera.rotateZ(Math.sin(t * 0.37) * 0.006 * sw);

    // Water
    const wu = (this.water.material as THREE.ShaderMaterial).uniforms;
    wu.time.value += dt * this.now.waveSpeed * (still ? 0 : 1);

    // Buoys bob and roll on the swell.
    for (const b of this.buoys) {
      const p = b.phase;
      b.group.position.y = (Math.sin(t * 0.9 + p) * 0.32 + Math.sin(t * 1.63 + p * 1.3) * 0.14) * sw - 0.1;
      b.group.rotation.z = Math.sin(t * 1.05 + p) * 0.1 * sw;
      b.group.rotation.x = Math.sin(t * 0.83 + p * 0.7) * 0.08 * sw;
    }

    // Rain
    const rainOn = this.now.rain > 0.01 && !still;
    this.rain.visible = this.now.rain > 0.01;
    if (rainOn) {
      const n = this.rainSpeed.length;
      const live = Math.floor(n * this.now.rain);
      for (let i = 0; i < live; i++) {
        const o = i * 6;
        const fall = this.rainSpeed[i] * dt;
        this.rainPos[o + 1] -= fall;
        this.rainPos[o + 4] -= fall;
        this.rainPos[o] -= fall * 0.11;
        this.rainPos[o + 3] -= fall * 0.11;
        if (this.rainPos[o + 1] < 0) {
          const x = rand(-70, 70);
          const z = rand(-90, 30);
          this.rainPos.set([x, 50, z, x - 0.12, 51.1, z], o);
        }
      }
      this.rain.geometry.setDrawRange(0, live * 2);
      this.rain.geometry.attributes.position.needsUpdate = true;
      this.rain.position.copy(this.camera.position).setY(0);
      this.rain.rotation.y = this.yaw;
    }

    // Storms strike on their own now and then.
    if (this.weather === "storm" && !still && t > this.nextAmbient) {
      this.bolt(rand(0.3, 0.5));
      this.shakeAt = t + 0.9;
      this.shake = Math.max(this.shake, 0.25);
      this.nextAmbient = t + rand(6, 14);
    }

    // Lightning: bolts flicker out; the whole scene brightens with them.
    this.flash = 0;
    for (const b of this.bolts) {
      b.t += dt;
      const o = flicker(b.t) * b.power;
      for (const m of b.mats) m.opacity = o * (m.userData.base as number);
      this.flash = Math.max(this.flash, o);
    }
    this.bolts = this.bolts.filter((b) => {
      if (b.t < 1.3) return true;
      this.scene.remove(b.group);
      disposeTree(b.group);
      return false;
    });
    this.renderer.toneMappingExposure = this.now.exposure * (1 + this.flash * 1.5);
    this.hemi.intensity = 1.6 + this.now.sunLight * 0.3 + this.flash * 3;
    this.fill.intensity = 0.6 + this.now.sunLight * 0.4 + this.flash * 2;

    this.renderer.render(this.scene, this.camera);

    // Where each buoy's lamp is on screen, for the HTML labels.
    if (this.opts.onFrame) {
      const w = this.canvas.clientWidth;
      const h = this.canvas.clientHeight;
      const out: BuoyScreen[] = [];
      for (const b of this.buoys) {
        b.lamp.getWorldPosition(this.tmp);
        const dist = this.tmp.distanceTo(this.camera.position);
        this.tmp.project(this.camera);
        const on = this.tmp.z < 1 && Math.abs(this.tmp.x) < 1.05 && this.tmp.y > -1.1 && this.tmp.y < 1.1;
        out.push({
          id: b.id,
          x: (this.tmp.x * 0.5 + 0.5) * w,
          y: (-this.tmp.y * 0.5 + 0.5) * h,
          on,
          scale: clamp(55 / dist, 0.62, 1.05),
        });
      }
      this.opts.onFrame(out);
    }

    if (!still || this.dirty) this.loop();
  };

  private applyLook(instant: boolean) {
    if (instant) lerpLook(this.now, this.target, 1);
    const l = this.now;
    const su = (this.sky.material as THREE.ShaderMaterial).uniforms;
    this.sun.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - l.sunElev), THREE.MathUtils.degToRad(SUN_AZIMUTH));
    su.zenith.value.copy(l.zenith);
    su.horizon.value.copy(l.horizon);
    su.sunTint.value.copy(l.sunTint);
    su.sunDir.value.copy(this.sun);
    su.haze.value = l.haze;
    su.flash.value = this.flash;
    const wu = (this.water.material as THREE.ShaderMaterial).uniforms;
    wu.sunDirection.value.copy(this.sun).normalize();
    wu.waterColor.value.copy(l.water);
    wu.distortionScale.value = l.distortion;
    this.sunLight.position.copy(this.sun).multiplyScalar(100);
    this.sunLight.intensity = l.sunLight;
    this.renderer.toneMappingExposure = l.exposure;
    (this.rain.material as THREE.LineBasicMaterial).opacity = 0.18 + l.rain * 0.3;
    const c = this.cloudColor.copy(l.cloudTint).multiplyScalar(0.94).lerp(WHITE, this.flash * 0.85);
    for (const cl of this.clouds) {
      const m = cl.sprite.material;
      m.opacity = smooth(cl.at - 0.12, cl.at + 0.12, l.clouds) * (0.6 + l.clouds * 0.38);
      m.color.copy(c);
    }
  }

  private bolt(power: number) {
    // In front of the viewer, a little to either side of the swap card.
    const side = Math.random() < 0.5 ? -1 : 1;
    const az = this.yaw + side * rand(0.22, 0.6);
    const dist = rand(1500, 2600);
    const fwd = new THREE.Vector3(-Math.sin(az), 0, -Math.cos(az));
    const right = new THREE.Vector3(Math.cos(az), 0, -Math.sin(az));
    const top = fwd.clone().multiplyScalar(dist).setY(rand(620, 820));
    const group = new THREE.Group();
    const mats: THREE.MeshBasicMaterial[] = [];
    const ribbon = (pts: THREE.Vector3[], width: number, color: number, base: number) => {
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      mat.userData.base = base;
      mats.push(mat);
      const pos: number[] = [];
      const idx: number[] = [];
      pts.forEach((p, i) => {
        const taper = 1 - (i / pts.length) * 0.5;
        const o = right.clone().multiplyScalar((width * taper) / 2);
        pos.push(p.x - o.x, p.y, p.z - o.z, p.x + o.x, p.y, p.z + o.z);
        if (i) idx.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2 - 1, i * 2 + 1, i * 2);
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      group.add(new THREE.Mesh(g, mat));
    };
    const channel = (from: THREE.Vector3, steps: number, drift: number, stepY: [number, number]) => {
      const pts = [from.clone()];
      for (let i = 0; i < steps; i++) {
        const p = pts[pts.length - 1].clone();
        p.addScaledVector(right, rand(-38, 38) + drift);
        p.y -= rand(stepY[0], stepY[1]);
        if (p.y < 0) p.y = 0;
        pts.push(p);
        if (p.y === 0) break;
      }
      return pts;
    };
    const main = channel(top, 40, 0, [18, 34]);
    const w = 4 + power * 3;
    ribbon(main, w * 9, 0x8c9cff, 0.35);
    ribbon(main, w * 3.2, 0xbfc8ff, 0.7);
    ribbon(main, w, 0xffffff, 1);
    for (let k = 0; k < 2 + Math.round(power * 2); k++) {
      const from = main[Math.floor(rand(0.15, 0.6) * main.length)];
      const br = channel(from, Math.floor(rand(4, 9)), (Math.random() < 0.5 ? -1 : 1) * rand(14, 26), [14, 26]);
      ribbon(br, w * 4, 0x8c9cff, 0.25);
      ribbon(br, w * 0.6, 0xffffff, 0.8);
    }
    this.scene.add(group);
    this.bolts.push({ group, mats, t: 0, power: 0.55 + power * 0.45 });
    this.loop();
  }
}

// ——— helpers ———

const WHITE = new THREE.Color(0xffffff);

/// Exact text swaps in a stock shader; throws if three.js changed the line,
/// so an upgrade can't silently undo them.
function patch(src: string, swaps: [string, string][]) {
  for (const [a, b] of swaps) {
    if (!src.includes(a)) throw new Error(`water shader changed: ${a}`);
    src = src.replace(a, b);
  }
  return src;
}
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const angleDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

/// Lightning's light over 1.3 s: a stroke, a dip, a restrike, a fade.
function flicker(t: number) {
  const keys: [number, number][] = [[0, 0], [0.03, 1], [0.09, 0.12], [0.15, 1], [0.26, 0.5], [0.32, 0.9], [0.7, 0.25], [1.3, 0]];
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const [t0, v0] = keys[i - 1];
      const [t1, v1] = keys[i];
      return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
    }
  }
  return 0;
}

function lerpLook(a: Look, b: Look, k: number) {
  for (const key of Object.keys(b) as (keyof Look)[]) {
    const v = b[key];
    if (typeof v === "number") (a[key] as number) += (v - (a[key] as number)) * k;
  }
  for (const c of COLOR_KEYS) a[c].lerp(b[c], k);
}

function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose?.();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
    else mat?.dispose?.();
  });
}

/// A tileable normal map for the water: a sum of waves whose frequencies are
/// whole numbers of cycles per tile, so the edges meet.
function waterNormals(size: number) {
  const waves = Array.from({ length: 34 }, () => {
    let kx = 0;
    let ky = 0;
    while (!kx && !ky) {
      kx = Math.round(rand(-14, 14));
      ky = Math.round(rand(-14, 14));
    }
    const k = Math.hypot(kx, ky);
    return { kx, ky, a: 1 / Math.pow(k, 1.35), p: rand(0, Math.PI * 2) };
  });
  const gx = new Float32Array(size * size);
  const gy = new Float32Array(size * size);
  let sum = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let dx = 0;
      let dy = 0;
      for (const w of waves) {
        const c = Math.cos(((w.kx * x + w.ky * y) / size) * Math.PI * 2 + w.p) * w.a;
        dx += c * w.kx;
        dy += c * w.ky;
      }
      gx[y * size + x] = dx;
      gy[y * size + x] = dy;
      sum += dx * dx + dy * dy;
    }
  }
  const s = 0.5 / Math.sqrt(sum / (size * size));
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const nx = -gx[i] * s;
    const ny = -gy[i] * s;
    const l = Math.hypot(nx, ny, 1);
    img.data[i * 4] = ((nx / l) * 0.5 + 0.5) * 255;
    img.data[i * 4 + 1] = ((ny / l) * 0.5 + 0.5) * 255;
    img.data[i * 4 + 2] = ((1 / l) * 0.5 + 0.5) * 255;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/// A soft cumulus puff: overlapping round lobes, lit from above.
function cloudCanvas(seed: number) {
  const w = 512;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const lobes = 16 + seed * 5;
  for (let i = 0; i < lobes; i++) {
    const u = rand(0.12, 0.88);
    const bulge = Math.sin(u * Math.PI);
    const x = u * w;
    const y = h * (0.72 - bulge * rand(0.12, 0.38));
    const r = h * rand(0.12, 0.26) * (0.6 + bulge * 0.6);
    const g = ctx.createRadialGradient(x, y - r * 0.3, r * 0.1, x, y, r);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.62, "rgba(250,251,253,0.85)");
    g.addColorStop(0.82, "rgba(242,245,249,0.35)");
    g.addColorStop(1, "rgba(235,238,243,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Shade the underside.
  ctx.globalCompositeOperation = "source-atop";
  const shade = ctx.createLinearGradient(0, h * 0.35, 0, h);
  shade.addColorStop(0, "rgba(150,160,175,0)");
  shade.addColorStop(1, "rgba(120,130,148,0.55)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, w, h);
  return canvas;
}

/// A marker buoy: a rounded float in the stock's colour with a white band,
/// a short mast and a glowing lamp on top.
function buoy(color: string) {
  const group = new THREE.Group();
  const c = new THREE.Color(color);
  const body = new THREE.Mesh(
    new THREE.LatheGeometry(
      [
        [0, -0.9],
        [0.75, -0.8],
        [1.05, -0.35],
        [1.08, 0.1],
        [0.9, 0.55],
        [0.45, 0.85],
        [0.12, 0.95],
        [0, 0.96],
      ].map(([x, y]) => new THREE.Vector2(x, y)),
      28,
    ),
    new THREE.MeshStandardMaterial({ color: c, roughness: 0.38, metalness: 0.05, emissive: c, emissiveIntensity: 0.14 }),
  );
  const band = new THREE.Mesh(
    new THREE.CylinderGeometry(1.1, 1.1, 0.2, 28, 1, true),
    new THREE.MeshStandardMaterial({ color: 0xf4f1e8, roughness: 0.5, side: THREE.DoubleSide }),
  );
  band.position.y = 0.05;
  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.07, 0.09, 1.5, 10),
    new THREE.MeshStandardMaterial({ color: 0x2b3236, roughness: 0.6 }),
  );
  mast.position.y = 1.6;
  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 16, 12),
    new THREE.MeshBasicMaterial({ color: c.clone().lerp(new THREE.Color(0xffffff), 0.55), toneMapped: false }),
  );
  lamp.position.y = 2.45;
  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture(),
      color: c.clone().lerp(new THREE.Color(0xffffff), 0.3),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      opacity: 0.85,
    }),
  );
  glow.scale.set(2.4, 2.4, 1);
  glow.position.y = 2.45;
  group.add(body, band, mast, lamp, glow);
  group.scale.setScalar(1.25);
  return { group, lamp };
}

let glowTex: THREE.Texture | undefined;
function glowTexture() {
  if (glowTex) return glowTex;
  const s = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = s;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,0.5)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  glowTex = new THREE.CanvasTexture(canvas);
  return glowTex;
}
