import {
  DirectionalLight,
  HemisphereLight,
  Mesh,
  MeshLambertMaterial,
  NearestFilter,
  OrthographicCamera,
  PCFSoftShadowMap,
  Scene,
  SRGBColorSpace,
  TextureLoader,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import atlas from "../../../../subprojects/whitelily-avatar/assets/bloom/bloom.png?inline";
import { createBloomGeometry } from "./bloomGeometry.js";

// Only redraw on interaction or resize. One mesh and one static shadow map
// are enough for the entire pose, including the hairpin and skirt petals.
export function mountBloomViewer(
  canvas: HTMLCanvasElement,
  ready: () => void,
  unavailable: () => void,
): () => void {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  const cleanup: Array<() => void> = [() => renderer.dispose()];
  let released = false;
  let loaded = false;
  const dispose = () => {
    if (released) return;
    released = true;
    for (const close of cleanup.reverse()) close();
  };
  try {
    renderer.setClearColor(0xf8f6fc);
    renderer.setPixelRatio(Math.min(2, Math.max(1.5, window.devicePixelRatio)));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    const scene = new Scene();
    const camera = new OrthographicCamera(-15, 15, 18, -18, 1, 120);
    camera.position.set(19, 3.4, 46);
    const controls = new OrbitControls(camera, canvas);
    cleanup.push(() => controls.dispose());
    controls.enablePan = false;
    controls.zoomToCursor = true;
    controls.minZoom = 0.85;
    controls.maxZoom = 2.8;
    controls.minPolarAngle = Math.PI / 4;
    controls.maxPolarAngle = Math.PI * 0.6;
    controls.update();
    controls.saveState();

    const key = new DirectionalLight(0xffecd6, 1.95);
    key.position.set(-19, 29, 34);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, {
      left: -18,
      right: 18,
      top: 18,
      bottom: -18,
      near: 5,
      far: 82,
    });
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.normalBias = 0.035;
    key.shadow.bias = -0.00025;
    cleanup.push(() => key.shadow.dispose());
    const rim = new DirectionalLight(0xfff0dc, 1.6);
    rim.position.set(12, 10, -16);
    scene.add(key, rim, new HemisphereLight(0xfffaff, 0xeee2ec, 1.95));

    const draw = () => {
      if (loaded && !released) renderer.render(scene, camera);
    };
    const resize = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w < 1 || h < 1 || released) return;
      const halfHeight = Math.max(18.2, (10 * h) / w);
      const halfWidth = (halfHeight * w) / h;
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    cleanup.push(() => observer.disconnect());
    controls.addEventListener("change", draw);
    const reset = () => controls.reset();
    // Keep keyboard interaction on the containing model button.
    const card = canvas.closest("button");
    const keyboard = (event: KeyboardEvent) => {
      if (event.metaKey || event.altKey || event.ctrlKey) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const angle = ((event.key === "ArrowLeft" ? 1 : -1) * Math.PI) / 12;
        camera.position.sub(controls.target).applyAxisAngle(camera.up, angle).add(controls.target);
        controls.update();
      } else if (event.key === "0") {
        reset();
      } else {
        return;
      }
      event.preventDefault();
    };
    card?.addEventListener("keydown", keyboard);
    canvas.addEventListener("dblclick", reset);
    cleanup.push(() => {
      controls.removeEventListener("change", draw);
      card?.removeEventListener("keydown", keyboard);
      canvas.removeEventListener("dblclick", reset);
    });
    const geometry = createBloomGeometry();
    cleanup.push(() => geometry.dispose());
    const texture = new TextureLoader().load(
      atlas,
      () => {
        if (released) return;
        try {
          loaded = true;
          resize();
          if (renderer.getContext().isContextLost()) unavailable();
          else ready();
        } catch {
          unavailable();
        }
      },
      undefined,
      () => {
        if (!released) unavailable();
      },
    );
    cleanup.push(() => texture.dispose());
    texture.colorSpace = SRGBColorSpace;
    texture.magFilter = texture.minFilter = NearestFilter;
    texture.generateMipmaps = false;
    const material = new MeshLambertMaterial({ map: texture });
    cleanup.push(() => material.dispose());
    const model = new Mesh(geometry, material);
    model.castShadow = model.receiveShadow = true;
    scene.add(model);
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
