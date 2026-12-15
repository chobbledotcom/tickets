// @ts-types="./three-surface.d.ts"
import * as THREE from "three";
import { lazyRef } from "#fp";
import {
  cameraStateAt,
  cursorStateAt,
  focusRectAt,
  pageToScreen,
} from "#scripts/guides/camera.ts";
import { frameAt, type GuideTimeline } from "#scripts/guides/timeline.ts";

/** Assign fields on a Three.js or DOM object whose API mutates in place. */
const updateObject = <T extends object>(target: T, patch: Partial<T>): void => {
  for (const [key, value] of Object.entries(patch)) {
    // single-assignment-ignore: Three.js and DOM APIs require in-place property updates
    Reflect.set(target, key, value);
  }
};

interface RenderResult {
  camera: { vignette: number; x: number; y: number; zoom: number };
  cursor: { pulse: number; visible: boolean; x: number; y: number };
  frame: string;
}

declare global {
  interface Window {
    renderAt: (atMs: number) => Promise<RenderResult>;
    rendererReady: boolean;
  }
}

const canvas = document.getElementById("stage");
const cursorElement = document.getElementById("cursor");
if (!(canvas instanceof HTMLCanvasElement) || !cursorElement) {
  throw new Error("The guide renderer page is incomplete");
}

const timeline: GuideTimeline = await (
  await fetch(new URL("timeline.json", location.href))
).json();
const viewport = timeline.viewport;

const renderer = new THREE.WebGLRenderer({
  alpha: false,
  antialias: true,
  canvas,
  preserveDrawingBuffer: true,
});
renderer.setClearColor(0x000000, 1);
// The render page is opened at a device scale factor above 1 during the video
// build, so the canvas must draw at device pixels or the frames lose their
// detail before ffmpeg ever sees them.
renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
renderer.setSize(viewport.width, viewport.height, false);

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(
  -viewport.width / 2,
  viewport.width / 2,
  viewport.height / 2,
  -viewport.height / 2,
  -1000,
  1000,
);
updateObject(camera.position, { z: 100 });
camera.updateProjectionMatrix();

const viewportPlane = (surface: THREE.Material): THREE.Mesh =>
  new THREE.Mesh(
    new THREE.PlaneGeometry(viewport.width, viewport.height),
    surface,
  );

const material = new THREE.MeshBasicMaterial({ toneMapped: false });
const frameMesh = viewportPlane(material);
// single-assignment-ignore: Three.js scene graph registers child objects
scene.add(camera, frameMesh);

const vignette = new THREE.ShaderMaterial({
  depthTest: false,
  depthWrite: false,
  fragmentShader: `
    varying vec2 vUv;
    uniform vec4 uFrameRect;
    uniform vec2 uFocusSize;
    uniform float uStrength;

    float roundedBox(vec2 point, vec2 halfSize, float radius) {
      vec2 q = abs(point) - halfSize + radius;
      return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - radius;
    }

    void main() {
      if (
        vUv.x < uFrameRect.x ||
        vUv.x > uFrameRect.x + uFrameRect.z ||
        vUv.y < uFrameRect.y ||
        vUv.y > uFrameRect.y + uFrameRect.w
      ) {
        gl_FragColor = vec4(0.0);
        return;
      }
      vec2 halfSize = uFocusSize * 0.5;
      float radius = min(halfSize.x, halfSize.y) * 0.08;
      float distance = roundedBox(vUv - 0.5, halfSize, radius);
      float outside = smoothstep(0.0, 0.008, distance);
      float border = 1.0 - smoothstep(0.0, 0.008, abs(distance));
      vec3 colour = mix(vec3(0.0), vec3(1.0), border);
      float alpha = outside * uStrength * 0.48 + border * uStrength * 0.85;
      gl_FragColor = vec4(colour, alpha);
    }
  `,
  transparent: true,
  uniforms: {
    uFocusSize: { value: new THREE.Vector2(1, 1) },
    uFrameRect: { value: new THREE.Vector4(0, 0, 1, 1) },
    uStrength: { value: 0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
});
const vignetteMesh = viewportPlane(vignette);
updateObject(vignetteMesh.position, { z: -1 });
// single-assignment-ignore: Three.js camera attaches child vignette mesh
camera.add(vignetteMesh);

const loader = new THREE.TextureLoader();
const loadTexture = (url: string): Promise<THREE.Texture> => {
  const settled = Promise.withResolvers<THREE.Texture>();
  loader.load(url, settled.resolve, undefined, settled.reject);
  return settled.promise;
};

const sampleCanvas = document.createElement("canvas");
updateObject(sampleCanvas, { height: 1, width: 1 });
const sampleContext = sampleCanvas.getContext("2d");
if (!sampleContext) throw new Error("The guide renderer has no 2D context");

/** Keep the space beyond the frame in the page's own background colour. A
 * focus near a page edge can move the frame, and black there reads as a broken
 * video rather than as padding. */
const matchBackground = (texture: THREE.Texture): void => {
  const image = texture.image;
  if (!(image instanceof HTMLImageElement)) return;
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  sampleContext.drawImage(
    image,
    Math.max(0, Math.floor(width / 2)),
    Math.max(0, height - 1),
    1,
    1,
    0,
    0,
    1,
    1,
  );
  const [red, green, blue] = sampleContext.getImageData(0, 0, 1, 1).data;
  renderer.setClearColor(
    new THREE.Color(red! / 255, green! / 255, blue! / 255),
    1,
  );
};

const [getShowing, setShowing] = lazyRef(() => "");
const setFrame = async (file: string): Promise<void> => {
  if (file === getShowing()) return;
  const texture = await loadTexture(
    new URL(`frames/${file}`, location.href).href,
  );
  updateObject(texture, {
    colorSpace: THREE.SRGBColorSpace,
    magFilter: THREE.LinearFilter,
    minFilter: THREE.LinearFilter,
  });
  material.map?.dispose();
  updateObject(material, { map: texture, needsUpdate: true });
  setShowing(file);
  matchBackground(texture);
};

const placeCursor = (atMs: number, cameraState: RenderResult["camera"]) => {
  const state = cursorStateAt(timeline.events, atMs);
  if (!state.visible) {
    cursorElement.style.setProperty("opacity", "0");
    return;
  }
  const point = pageToScreen(state, cameraState, viewport);
  const scale =
    canvas.clientWidth === 0 ? 1 : canvas.clientWidth / viewport.width;
  cursorElement.style.setProperty("opacity", "1");
  cursorElement.style.setProperty(
    "transform",
    `translate(${point.x * scale}px, ${point.y * scale}px)`,
  );
  const ring = cursorElement.firstElementChild;
  if (ring instanceof HTMLElement) {
    ring.style.setProperty("transform", `scale(${1 + state.pulse * 0.8})`);
  }
};

const renderAt = async (atMs: number): Promise<RenderResult> => {
  const frame = frameAt(timeline.frames, atMs);
  await setFrame(frame.file);
  const state = cameraStateAt(timeline.events, viewport, atMs);
  updateObject(camera.position, { x: state.x, y: state.y });
  updateObject(camera, { zoom: state.zoom });
  camera.updateProjectionMatrix();

  const frameRect = vignette.uniforms.uFrameRect?.value;
  if (frameRect instanceof THREE.Vector4) {
    // single-assignment-ignore: Three.js shader uniform updates Vector4 in place
    frameRect.set(
      0.5 - (0.5 + state.x / viewport.width) * state.zoom,
      0.5 - (0.5 + state.y / viewport.height) * state.zoom,
      state.zoom,
      state.zoom,
    );
  }

  const focus = focusRectAt(timeline.events, atMs);
  const size = vignette.uniforms.uFocusSize?.value;
  if (size instanceof THREE.Vector2 && focus) {
    // single-assignment-ignore: Three.js shader uniform updates Vector2 in place
    size.set(
      Math.min(1, (focus.width * state.zoom) / viewport.width),
      Math.min(1, (focus.height * state.zoom) / viewport.height),
    );
  }
  const strength = vignette.uniforms.uStrength;
  if (strength) {
    updateObject(strength, { value: focus ? state.vignette : 0 });
  }

  placeCursor(atMs, state);
  renderer.render(scene, camera);
  const cursor = cursorStateAt(timeline.events, atMs);
  return {
    camera: state,
    cursor: {
      pulse: cursor.pulse,
      visible: cursor.visible,
      x: cursor.x,
      y: cursor.y,
    },
    frame: frame.file,
  };
};

updateObject(window, { renderAt, rendererReady: true });
