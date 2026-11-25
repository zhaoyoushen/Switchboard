import { nativeImage, type NativeImage } from 'electron';

export type Hue = 'green' | 'red' | 'yellow' | 'grey' | 'brand';

const RGB: Record<Hue, number> = {
  green: 0x3fb950,
  red: 0xf85149,
  yellow: 0xe6aa28,
  grey: 0x6e7681,
  brand: 0xd97757,
};

const drawn = new Map<string, NativeImage>();

/**
 * A filled circle with a soft edge, painted straight into a BGRA bitmap.
 * Used for the tray, the taskbar overlay, notifications and the window icon.
 */
export function disc(hue: Hue, px: number): NativeImage {
  const cacheKey = `${hue}@${px}`;
  const cached = drawn.get(cacheKey);
  if (cached) return cached;

  const rgb = RGB[hue];
  const pixels = Buffer.alloc(px * px * 4);
  const centre = (px - 1) / 2;
  const radius = px * 0.42;
  let offset = 0;
  for (let row = 0; row < px; row++) {
    for (let col = 0; col < px; col++) {
      const fromCentre = Math.hypot(col - centre, row - centre);
      const coverage = Math.min(1, Math.max(0, radius - fromCentre + 0.5));
      pixels[offset++] = rgb & 0xff;
      pixels[offset++] = (rgb >> 8) & 0xff;
      pixels[offset++] = (rgb >> 16) & 0xff;
      pixels[offset++] = Math.round(coverage * 255);
    }
  }
  const image = nativeImage.createFromBitmap(pixels, { width: px, height: px });
  drawn.set(cacheKey, image);
  return image;
}
