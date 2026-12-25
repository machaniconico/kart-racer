import * as THREE from 'three';

/** One world-space batch for the entire field. */
export class SlipstreamVisuals extends THREE.InstancedMesh {
  private readonly ribbon = new THREE.Object3D();

  constructor() {
    super(new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial({
      color: new THREE.Color(0x7df9ff).multiplyScalar(1.75), transparent: true, opacity: 0.72, toneMapped: false,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }), 8 * 12);
    this.frustumCulled = false;
    this.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.count = 0;
  }

  submit(root: THREE.Object3D, slipstream: number, time: number, reduced: boolean) {
    if (reduced || slipstream <= 0) return;
    root.updateWorldMatrix(true, false);
    for (let i = 0; i < 12 && this.count < this.instanceMatrix.count; i++) {
      const t = (time * (1.5 + i % 3 * 0.27) + i * 0.618) % 1;
      const side = i % 2 ? -1 : 1;
      const width = Math.sin(t * Math.PI) * 0.062;
      const s = this.ribbon;
      s.position.set(side * (1.36 + t * 0.64 + i % 3 * 0.19), 0.24 + i % 5 * 0.31, 2.5 - t * 8);
      s.rotation.y = -side * 0.08;
      s.scale.set(width, width * 0.38, 1.4 + 1.3 * t);
      s.updateMatrix();
      this.setMatrixAt(this.count++, s.matrix.premultiply(root.matrixWorld));
    }
    this.instanceMatrix.needsUpdate = true;
  }
}
