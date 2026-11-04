import { nativeImage, NativeImage } from 'electron';

export type DotColor = 'green' | 'red' | 'yellow' | 'gray' | 'brand';

const COLORS: Record<DotColor, [number, number, number]> = {
  green: [63, 185, 80],
  red: [248, 81, 73],
  yellow: [230, 170, 40],
  gray: [110, 118, 129],
  brand: [217, 119, 87],
};

const cache = new Map<string, NativeImage>();

/** 生成一个抗锯齿的圆点图标（BGRA 位图），用于托盘 / 任务栏角标 / 窗口图标 */
export function dotIcon(color: DotColor, size = 32): NativeImage {
  const key = `${color}:${size}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const [r, g, b] = COLORS[color];
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  const rad = size * 0.42;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      const a = Math.max(0, Math.min(1, rad - d + 0.5));
      const i = (y * size + x) * 4;
      buf[i] = b;
      buf[i + 1] = g;
      buf[i + 2] = r;
      buf[i + 3] = Math.round(a * 255);
    }
  }
  const img = nativeImage.createFromBitmap(buf, { width: size, height: size });
  cache.set(key, img);
  return img;
}
