export interface KartCustomization {
  color: number;
  number: number;
  rimColor: number;
}

export const DEFAULT_KART_CUSTOM: Readonly<KartCustomization> = {
  color: 0xffbf38, number: 1, rimColor: 0xfdb75a,
};

export const KART_COLOR_PRESETS = [
  { name: 'サンバースト黄', hex: 0xffbf38 },
  { name: 'クリムゾン赤', hex: 0xe83b3b },
  { name: 'コバルト青', hex: 0x2f88ff },
  { name: 'エメラルド緑', hex: 0x28c780 },
  { name: 'ネオンピンク', hex: 0xff4fa3 },
  { name: 'バイオレット', hex: 0x8c5bff },
  { name: 'パール白', hex: 0xeef2f7 },
  { name: 'ブレイズ橙', hex: 0xff7326 },
  { name: 'オーロラシアン', hex: 0x24e5d2 },
  { name: 'ディープネイビー', hex: 0x1f3c88 },
  { name: 'サンゴコーラル', hex: 0xff6b6b },
  { name: 'オブシディアン黒', hex: 0x232933 },
] as const;

export const KART_RIM_PRESETS = [
  { name: 'ゴールド', hex: 0xfdb75a },
  { name: 'シルバー', hex: 0xd9e3ed },
  { name: 'クリムゾン', hex: 0xff4252 },
  { name: 'シアン', hex: 0x4ceeff },
  { name: 'ステルス黒', hex: 0x2a303a },
  { name: 'エメラルド', hex: 0x34e89e },
  { name: 'ネオンピンク', hex: 0xff5ca8 },
  { name: 'サンバースト橙', hex: 0xff8c2b },
] as const;

export function sanitizeKartCustom(raw: unknown): KartCustomization {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_KART_CUSTOM };
  const { color, number, rimColor } = raw as Partial<KartCustomization>;
  return {
    color: KART_COLOR_PRESETS.find(p => p.hex === color)?.hex ?? DEFAULT_KART_CUSTOM.color,
    number: typeof number === 'number' && Number.isInteger(number) && number >= 1 && number <= 99
      ? number : DEFAULT_KART_CUSTOM.number,
    rimColor: KART_RIM_PRESETS.find(p => p.hex === rimColor)?.hex ?? DEFAULT_KART_CUSTOM.rimColor,
  };
}
