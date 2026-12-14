/** Narrow Three.js surface used by the guide video renderer. */

export const SRGBColorSpace: string;
export const LinearFilter: number;

export class Color {
  constructor(r: number, g: number, b: number);
}

export class Vector2 {
  x: number;
  y: number;
  constructor(x?: number, y?: number);
  set(x: number, y: number): this;
}

export class Vector4 {
  x: number;
  y: number;
  z: number;
  w: number;
  constructor(x?: number, y?: number, z?: number, w?: number);
  set(x: number, y: number, z: number, w: number): this;
}

export class Object3D {
  position: { x: number; y: number; z: number };
  add(...objects: Object3D[]): this;
}

export class Scene extends Object3D {}

export class OrthographicCamera extends Object3D {
  zoom: number;
  constructor(
    left: number,
    right: number,
    top: number,
    bottom: number,
    near: number,
    far: number,
  );
  updateProjectionMatrix(): void;
}

export class PlaneGeometry {
  constructor(width?: number, height?: number);
}

export class Material {
  needsUpdate: boolean;
}

export class Texture {
  colorSpace: string;
  image: unknown;
  magFilter: number;
  minFilter: number;
  dispose(): void;
}

export class MeshBasicMaterial extends Material {
  map: Texture | null;
  constructor(parameters?: { toneMapped?: boolean });
}

export class ShaderMaterial extends Material {
  uniforms: Record<string, { value: unknown }>;
  constructor(parameters?: {
    depthTest?: boolean;
    depthWrite?: boolean;
    fragmentShader?: string;
    transparent?: boolean;
    uniforms?: Record<string, { value: unknown }>;
    vertexShader?: string;
  });
}

export class Mesh extends Object3D {
  constructor(geometry?: PlaneGeometry, material?: Material);
}

export class TextureLoader {
  load(
    url: string,
    onLoad?: (data: Texture) => void,
    onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ): Texture;
}

export class WebGLRenderer {
  constructor(parameters?: {
    alpha?: boolean;
    antialias?: boolean;
    canvas?: HTMLCanvasElement;
    preserveDrawingBuffer?: boolean;
  });
  render(scene: Scene, camera: OrthographicCamera): void;
  setClearColor(color: Color | number, alpha?: number): void;
  setPixelRatio(value: number): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
}
