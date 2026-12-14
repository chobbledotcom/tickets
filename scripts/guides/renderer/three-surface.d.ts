/** Narrow Three.js surface used by the guide video renderer. */

export declare const SRGBColorSpace: string;
export declare const LinearFilter: number;

export declare class Color {
  constructor(r: number, g: number, b: number);
}

export declare class Vector2 {
  x: number;
  y: number;
  constructor(x?: number, y?: number);
  set(x: number, y: number): this;
}

export declare class Vector4 {
  x: number;
  y: number;
  z: number;
  w: number;
  constructor(x?: number, y?: number, z?: number, w?: number);
  set(x: number, y: number, z: number, w: number): this;
}

declare class Object3D {
  position: { x: number; y: number; z: number };
  add(...objects: Object3D[]): this;
}

export declare class Scene extends Object3D {}

export declare class OrthographicCamera extends Object3D {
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

export declare class PlaneGeometry {
  constructor(width?: number, height?: number);
}

export declare class Material {
  needsUpdate: boolean;
}

export declare class Texture {
  colorSpace: string;
  image: unknown;
  magFilter: number;
  minFilter: number;
  dispose(): void;
}

export declare class MeshBasicMaterial extends Material {
  map: Texture | null;
  constructor(parameters?: { toneMapped?: boolean });
}

export declare class ShaderMaterial extends Material {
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

export declare class Mesh extends Object3D {
  constructor(geometry?: PlaneGeometry, material?: Material);
}

export declare class TextureLoader {
  load(
    url: string,
    onLoad?: (data: Texture) => void,
    onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ): Texture;
}

export declare class WebGLRenderer {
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
