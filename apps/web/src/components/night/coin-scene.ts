import * as THREE from "three";

/// The $TRIDENT coin: a silver coin with a raised rim, a reeded edge and an
/// embossed trident on both faces, lit by a black-and-white studio so the metal
/// shows the hard light/dark sweep of a polished coin. It sways, bobs, follows
/// the pointer a little and makes a full turn every few seconds.
///
/// mountCoin() draws into `host` (sized by CSS) and returns a handle to stop it.
/// Under prefers-reduced-motion it draws one still frame.

export type CoinHandle = { dispose: () => void };

const SPIN_EVERY = 9; // seconds between full turns
const SPIN_TIME = 1.7;

export function mountCoin(host: HTMLElement, onReady?: () => void): CoinHandle {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.domElement.className = "coin-canvas";
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  camera.position.set(0, 0, 5.3);

  // Studio: a black room with a few white softboxes and a faint lavender
  // bounce, turned into a reflection map. This is what makes the silver read
  // as polished metal (half bright, half black) instead of flat grey.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshBasicMaterial({ color: 0x050407, side: THREE.BackSide })));
  const panel = (w: number, h: number, color: number, intensity: number, pos: [number, number, number], face = true) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }));
    m.position.set(...pos);
    if (face) m.lookAt(0, 0, 0);
    envScene.add(m);
  };
  // The faces mirror what is in front of them, so the big softboxes sit on the
  // camera side: as the coin sways the bright/dark split sweeps across it.
  // Key: a wall of light behind the camera whose lower-right corner sits just
  // off the line of sight, so the face is half white, half black, and the
  // split slides across it as the coin sways.
  panel(11, 11, 0xffffff, 2.8, [-6.4, 6.2, 9.8], false);
  panel(3, 16, 0xffffff, 3.2, [9, 1, 7]); // tall strip, right, in front
  panel(12, 3, 0xb9a4ff, 1.1, [0, -8, 4]); // lavender floor bounce
  panel(5, 5, 0xffffff, 1.6, [0, 3, -8]); // rim light from behind
  const env = pmrem.fromScene(envScene, 0.035).texture;
  scene.environment = env;

  // ---- The coin, built standing on its edge axis (Y), then turned to face the camera.
  const coin = new THREE.Group();
  const metal = new THREE.MeshPhysicalMaterial({ color: 0xe6e5ec, metalness: 1, roughness: 0.17, clearcoat: 0.45, clearcoatRoughness: 0.15 });
  const polished = new THREE.MeshPhysicalMaterial({ color: 0xf7f6fb, metalness: 1, roughness: 0.12, clearcoat: 0.7, clearcoatRoughness: 0.08 });

  // Body: face, raised rim and edge in one lathe profile (radius, height).
  const profile = [
    [0, 0.07], [0.775, 0.07], [0.8, 0.082], [0.85, 0.1], [0.955, 0.1], [0.99, 0.086], [1, 0.062],
    [1, -0.062], [0.99, -0.086], [0.955, -0.1], [0.85, -0.1], [0.8, -0.082], [0.775, -0.07], [0, -0.07],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  coin.add(new THREE.Mesh(new THREE.LatheGeometry(profile, 160), metal));

  // Reeded edge: fine vertical ridges from a bump map on a thin band.
  const reed = document.createElement("canvas");
  reed.width = 512;
  reed.height = 4;
  const rc = reed.getContext("2d")!;
  for (let x = 0; x < 512; x += 4) {
    rc.fillStyle = "#fff";
    rc.fillRect(x, 0, 2, 4);
    rc.fillStyle = "#333";
    rc.fillRect(x + 2, 0, 2, 4);
  }
  const reedTex = new THREE.CanvasTexture(reed);
  reedTex.wrapS = THREE.RepeatWrapping;
  reedTex.repeat.set(2, 1);
  const edge = new THREE.Mesh(
    new THREE.CylinderGeometry(1.002, 1.002, 0.11, 256, 1, true),
    new THREE.MeshPhysicalMaterial({ color: 0xcfced6, metalness: 1, roughness: 0.3, bumpMap: reedTex, bumpScale: 2.5 }),
  );
  coin.add(edge);

  // A fine ring line just inside the rim, on both faces.
  for (const side of [1, -1]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.735, 0.007, 8, 160), polished);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.072 * side;
    coin.add(ring);
  }

  // The trident, embossed on both faces.
  const trident = tridentGeometry();
  for (const side of [1, -1]) {
    const m = new THREE.Mesh(trident, polished);
    m.rotation.x = -Math.PI / 2 * side;
    m.position.y = 0.068 * side;
    if (side < 0) m.rotation.z = Math.PI; // keep it upright on the back
    coin.add(m);
  }

  coin.rotation.x = Math.PI / 2; // face the camera
  const holder = new THREE.Group();
  holder.add(coin);
  scene.add(holder);

  // A soft key light adds a moving highlight on top of the reflections.
  const key = new THREE.DirectionalLight(0xffffff, 1.1);
  key.position.set(-2, 3, 4);
  scene.add(key);

  // ---- Size, pointer, visibility
  const resize = () => {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  const onMove = (e: PointerEvent) => {
    pointer.tx = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.ty = (e.clientY / window.innerHeight) * 2 - 1;
  };
  window.addEventListener("pointermove", onMove, { passive: true });

  let visible = true;
  const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
  io.observe(host);

  const clock = new THREE.Clock();
  let raf = 0;
  let readySent = false;
  const frame = () => {
    raf = requestAnimationFrame(frame);
    if (!visible || document.hidden) return;
    draw(clock.getElapsedTime());
  };
  const draw = (t: number) => {
    pointer.x += (pointer.tx - pointer.x) * 0.05;
    pointer.y += (pointer.ty - pointer.y) * 0.05;
    // Sway, plus one eased full turn every SPIN_EVERY seconds.
    const cycle = t % SPIN_EVERY;
    const spin = cycle < SPIN_TIME ? easeInOut(cycle / SPIN_TIME) * Math.PI * 2 : 0;
    holder.rotation.y = Math.sin(t * 0.55) * 0.42 + spin + pointer.x * 0.25;
    holder.rotation.x = Math.sin(t * 0.37) * 0.14 - 0.06 + pointer.y * 0.18;
    holder.rotation.z = Math.sin(t * 0.23) * 0.05;
    holder.position.y = Math.sin(t * 0.8) * 0.04;
    key.position.x = Math.sin(t * 0.3) * 3;
    renderer.render(scene, camera);
    if (!readySent) {
      readySent = true;
      onReady?.();
    }
  };

  if (reduce) draw(1.2);
  else frame();

  return {
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener("pointermove", onMove);
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      [metal, polished, edge.material as THREE.Material].forEach((m) => m.dispose());
      reedTex.dispose();
      env.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

/// The trident as flat shapes (y up, about 1.3 tall), extruded with a bevel.
function tridentGeometry() {
  const shapes: THREE.Shape[] = [];
  const poly = (pts: [number, number][]) => {
    const s = new THREE.Shape();
    s.moveTo(...pts[0]);
    for (const p of pts.slice(1)) s.lineTo(...p);
    s.closePath();
    shapes.push(s);
  };
  const w = 0.045; // half width of the shaft and prongs
  // Shaft and centre prong, with a barbed head.
  poly([[-w, -0.6], [w, -0.6], [w, 0.43], [0.115, 0.4], [0, 0.66], [-0.115, 0.4], [-w, 0.43]]);
  // Side prongs, barbed heads leaning out.
  for (const s of [-1, 1]) {
    const x0 = 0.3 * s;
    const head: [number, number][] = [[-w, 0.02], [w, 0.02], [w, 0.34], [0.11, 0.31], [0.03, 0.56], [-0.075, 0.33], [-w, 0.36]];
    poly(head.map(([x, y]) => [x0 + x * s, y]));
  }
  // Crossbar with rounded lower corners.
  const bar = new THREE.Shape();
  bar.moveTo(-0.345, 0.1);
  bar.lineTo(0.345, 0.1);
  bar.lineTo(0.345, 0.04);
  bar.quadraticCurveTo(0.345, -0.07, 0.2, -0.07);
  bar.lineTo(-0.2, -0.07);
  bar.quadraticCurveTo(-0.345, -0.07, -0.345, 0.04);
  bar.closePath();
  shapes.push(bar);
  // Grip rings and a pommel.
  for (const y of [-0.3, -0.38]) poly([[-0.075, y - 0.018], [0.075, y - 0.018], [0.075, y + 0.018], [-0.075, y + 0.018]]);
  const pommel = new THREE.Shape();
  pommel.absarc(0, -0.62, 0.07, 0, Math.PI * 2, false);
  shapes.push(pommel);

  const g = new THREE.ExtrudeGeometry(shapes, { depth: 0.03, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.01, bevelSegments: 3, curveSegments: 24 });
  g.translate(0, 0.0, 0);
  g.scale(1.02, 1.02, 1);
  return g;
}
