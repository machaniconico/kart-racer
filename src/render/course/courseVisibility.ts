import * as THREE from 'three';

// At 90 m the edge bevels cover less than a pixel. Keep the continuous
// silhouettes and alternating curb tint without drawing all the end caps.
function distantProfile(mesh: THREE.InstancedMesh) {
  let geometry: THREE.BufferGeometry;
  switch (mesh.name) {
    case 'curbs': geometry = new THREE.PlaneGeometry(0.65, 1).rotateX(-Math.PI / 2).translate(0, 0.08, 0); break;
    case 'rails': geometry = new THREE.PlaneGeometry(1, 0.54).rotateY(Math.PI / 2); break;
    case 'posts': geometry = new THREE.PlaneGeometry(0.22, 1.05).rotateY(Math.PI / 4); break;
    default: return;
  }
  const material = (mesh.material as THREE.MeshStandardMaterial).clone();
  material.side = THREE.DoubleSide;
  const far = new THREE.InstancedMesh(geometry, material, mesh.count);
  far.name = 'distant:' + mesh.name;
  if (mesh.instanceColor) far.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(mesh.count * 3), 3);
  return far;
}

function dynamic(mesh: THREE.InstancedMesh) {
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
}

function upload(mesh: THREE.InstancedMesh) {
  const { instanceMatrix, instanceColor, count } = mesh;
  if (count === 0) return;
  if (typeof instanceMatrix.addUpdateRange === 'function') {
    instanceMatrix.clearUpdateRanges?.();
    instanceMatrix.addUpdateRange(0, count * 16);
  }
  instanceMatrix.needsUpdate = true;
  if (instanceColor) {
    if (typeof instanceColor.addUpdateRange === 'function') {
      instanceColor.clearUpdateRanges?.();
      instanceColor.addUpdateRange(0, count * 3);
    }
    instanceColor.needsUpdate = true;
  }
}

/** Compact static course batches before Three submits either pass. Place casters
 * first so the shadow pass can draw just its prefix of the same GPU buffer. */
export function courseVisibility(group: THREE.Group, sun: THREE.DirectionalLight, fogFar: number) {
  const view = new THREE.Frustum();
  const projection = new THREE.Matrix4();
  const matrix = new THREE.Matrix4();
  const batches: Array<(camera: THREE.PerspectiveCamera, shadow: THREE.Frustum | null) => void> = [];
  const distant: THREE.InstancedMesh[] = [];
  group.updateMatrixWorld(true);
  group.traverse(mesh => {
    if (!(mesh instanceof THREE.InstancedMesh) || mesh.count < 16 || mesh.morphTexture) return;
    const far = distantProfile(mesh);
    if (far) {
      distant.push(far);
      dynamic(far);
    }
    mesh.geometry.computeBoundingSphere();
    const bounds = Array.from({ length: mesh.count }, (_, i) => {
      mesh.getMatrixAt(i, matrix);
      return mesh.geometry.boundingSphere!.clone().applyMatrix4(matrix.premultiply(mesh.matrixWorld));
    });
    const matrices = Float32Array.from(mesh.instanceMatrix.array);
    const colors = mesh.instanceColor && Float32Array.from(mesh.instanceColor.array);
    // Cache the views once. TypedArray.subarray would create a view per visible instance.
    const matrixSlices = bounds.map((_, i) => matrices.subarray(i * 16, i * 16 + 16));
    const colorSlices = colors && bounds.map((_, i) => colors.subarray(i * 3, i * 3 + 3));
    dynamic(mesh);
    function append(target: THREE.InstancedMesh, i: number) {
      const slot = target.count++;
      target.instanceMatrix.array.set(matrixSlices[i], slot * 16);
      if (colorSlices) target.instanceColor!.array.set(colorSlices[i], slot * 3);
    }
    let casters = 0, total = 0;
    if (mesh.castShadow) {
      mesh.onBeforeShadow = () => { mesh.count = casters; };
      mesh.onAfterShadow = () => { mesh.count = total; };
    }
    batches.push((camera, shadow) => {
      mesh.count = 0;
      if (far) far.count = 0;
      const casterFrustum = mesh.castShadow ? shadow : null;
      if (casterFrustum) {
        for (let i = 0; i < bounds.length; i++) if (casterFrustum.intersectsSphere(bounds[i])) append(mesh, i);
        casters = mesh.count;
      }
      for (let i = 0; i < bounds.length; i++) {
        const sphere = bounds[i];
        if (!view.intersectsSphere(sphere) || casterFrustum?.intersectsSphere(sphere)) continue;
        append(far && sphere.center.distanceToSquared(camera.position) > 90 ** 2 ? far : mesh, i);
      }
      total = mesh.count;
      if (total) upload(mesh);
      if (far) upload(far);
    });
  });
  for (const mesh of distant) group.add(mesh);
  return (camera: THREE.PerspectiveCamera, shadows = true, updateShadow = shadows) => {
    view.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    // Beyond the opaque fog plane all course instances resolve to the same color.
    const farPlane = view.planes[4];
    farPlane.constant -= Math.max(0, camera.far - fogFar);
    // The previous shadow texture still uses its original matrix on skipped frames.
    if (updateShadow) sun.shadow.updateMatrices(sun);
    const shadow = shadows ? sun.shadow.getFrustum() : null;
    for (const update of batches) update(camera, shadow);
  };
}
