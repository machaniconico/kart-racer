import * as THREE from 'three';
import type { CourseTheme } from './CourseTheme';

// Five-column glyphs for headless builds and browsers without a 2D context.
const glyphs: Record<string, number[]> = {
  A:[126,9,9,9,126], B:[127,73,73,73,54], C:[62,65,65,65,34], D:[127,65,65,34,28],
  E:[127,73,73,73,65], F:[127,9,9,9,1], G:[62,65,73,73,122], H:[127,8,8,8,127],
  I:[65,65,127,65,65], J:[32,64,64,64,63], K:[127,8,20,34,65], L:[127,64,64,64,64],
  M:[127,2,4,2,127], N:[127,4,8,16,127], O:[62,65,65,65,62], P:[127,9,9,9,6],
  Q:[62,65,81,33,94], R:[127,9,25,41,70], S:[38,73,73,73,50], T:[1,1,127,1,1],
  U:[63,64,64,64,63], V:[31,32,64,32,31], W:[127,32,16,32,127], X:[99,20,8,20,99],
  Y:[7,8,112,8,7], Z:[97,81,73,69,67], '›':[0,65,34,20,8], '‹':[8,20,34,65,0],
};

export class CourseLabels {
  private readonly rows = ['POCKET CIRCUIT', '› › ›', '‹ ‹ ‹'];
  private readonly material: THREE.MeshBasicMaterial;
  private static readonly width = 768;
  private static readonly height = 96;

  constructor(colors: CourseTheme['colors'], splits: string[]) {
    this.rows.push(...splits);
    const { width, height } = CourseLabels;
    const total = height * this.rows.length;
    const canvas = typeof document !== 'undefined' && document.createElement?.('canvas');
    if (canvas) { canvas.width = width; canvas.height = total; }
    const ctx = canvas && canvas.getContext?.('2d');
    const context = ctx && typeof ctx.fillRect === 'function' && typeof ctx.fillText === 'function' ? ctx : null;
    const pixels = new Uint8Array(context ? 0 : width * total * 4);
    this.rows.forEach((text, row) => {
      const bg = row ? colors.signBackground : colors.bannerBackground;
      const fg = row ? colors.signText : colors.bannerText;
      const y = row * height;
      if (context) {
        context.fillStyle = bg;
        context.fillRect(0, y, width, height);
        context.fillStyle = fg;
        if (row === 1 || row === 2) {
          // Give the bend cues the full sign width independent of font metrics.
          for (let j = 10; j < height - 10; j++) {
            const shift = (row === 1 ? 1 : -1) * (58 - 3 * Math.abs(j - height / 2));
            for (const x of [108, 338, 568]) context.fillRect(x + shift, y + j, 92, 1);
          }
          return;
        }
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.font = '900 76px system-ui, sans-serif';
        context.fillText(text, width / 2, y + height / 2, width * 0.93);
      } else {
        const palette = [bg, fg].map(hex => new THREE.Color(hex).getHex());
        const letters = text.toUpperCase();
        for (let j = 0; j < height; j++) for (let x = 0; x < width; x++) {
          const col = Math.floor(x / width * (letters.length * 6 + 2)) - 1;
          const line = Math.floor(j / height * 9) - 1;
          const bits = glyphs[letters[Math.floor(col / 6)]]?.[col % 6] ?? 0;
          const rgb = palette[(bits >> line) & 1];
          pixels.set([rgb >> 16, rgb >> 8, rgb, 255], ((total - y - j - 1) * width + x) * 4);
        }
      }
    });
    const map = canvas && context ? new THREE.CanvasTexture(canvas) : new THREE.DataTexture(pixels, width, total);
    map.colorSpace = THREE.SRGBColorSpace;
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.generateMipmaps = true;
    map.needsUpdate = true;
    this.material = new THREE.MeshBasicMaterial({ map, toneMapped: false });
  }

  face(text: string) {
    const geometry = new THREE.PlaneGeometry();
    const uv = geometry.getAttribute('uv');
    const row = this.rows.indexOf(text);
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - (row + 0.97 - uv.getY(i) * 0.94) / this.rows.length);
    return new THREE.Mesh(geometry, this.material);
  }
}
