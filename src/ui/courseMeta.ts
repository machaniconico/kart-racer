import type { TrackId } from '../sim';

export interface CourseMeta {
  readonly tags: readonly string[];
  readonly summary: string;
}

/** Per-course trait tags and one-line flavor copy shown on the title course strip. */
export const COURSE_META: Readonly<Record<TrackId, CourseMeta>> = {
  meadow:     { tags: ['バランス標準', '草原ループ'], summary: 'すべての基本が詰まった爽快な草原サーキット。' },
  canyon:     { tags: ['渓谷分岐', 'ダート＆ブースト'], summary: '砂塵舞う赤岩の渓谷。ショートカットで一気に抜け出せ。' },
  snowpeak:   { tags: ['降雪・氷路面', 'バンク旋回'], summary: '滑りやすい雪と氷の峠。バンクを活かして鋭く曲がれ。' },
  neon:       { tags: ['高速ドリフト', '動く障害物'], summary: 'ネオン雨の高速都市。回転床と連続ドリフトで攻めろ。' },
  harbor:     { tags: ['海風・横風', '港湾分岐'], summary: '潮風が吹く港のコース。ゲートと分岐を見極めろ。' },
  forest:     { tags: ['高グリップ', '木漏れ日テクニカル'], summary: 'ホタルが舞う森の小道。軽快なハンドリングで駆け抜けろ。' },
  volcano:    { tags: ['火の粉', 'ハイパワーブースト'], summary: '火の粉が舞い上がる灼熱のカルデラ。ブーストの伸びが強力。' },
  skyline:    { tags: ['ビル風・横風', '連続ドリフト'], summary: '摩天楼の合間を縫う空中都市。ドリフトターボが素早く溜まる。' },
  dunes:      { tags: ['砂嵐・横風', '砂丘スリップ'], summary: '吹きつける砂嵐に逆らい、黄金の砂丘を駆け抜けろ。' },
  garden:     { tags: ['桜吹雪', '高グリップ'], summary: '花びら舞う庭園コース。抜群のグリップで美しくコーナリング。' },
  speedway:   { tags: ['超高速オーバル', 'ハイブースト'], summary: '最高速が伸びる、全開勝負の超高速ステージ。' },
  bayou:      { tags: ['ホタル湿原', 'ぬかるみスリップ'], summary: '月夜の湿原。滑りやすい路面をドリフトで制覇せよ。' },
  cavern:     { tags: ['氷晶の煌めき', '氷＆ゲート'], summary: '結晶が光る地下洞窟。氷の路面と開閉ゲートを突破せよ。' },
  temple:     { tags: ['遺跡ギミック', '高ジャンプ'], summary: '古代遺跡の回転床とジャンプ台が待つテクニカルコース。' },
  serpentine: { tags: ['超ドリフト特化', '九十九折り'], summary: '連続ヘアピンの峠道。ミニターボが最速で溜まる。' },
  lunar:      { tags: ['低重力ジャンプ', '星屑の月面'], summary: '重力が軽く、ジャンプで高く遠くへ宙を舞う月面コース。' },
  summit:     { tags: ['吹雪・強横風', '急勾配ダウンヒル'], summary: '猛吹雪の山頂から一気に駆け下りる極限ダウンヒル。' },
  chasm:      { tags: ['谷風・横風', '大峡谷ジャンプ'], summary: '深い峡谷を飛び越える豪快なロングジャンプコース。' },
  velodrome:  { tags: ['超高速バンク', '壁走りボウル'], summary: '急傾斜バンクと最高速アップが噛み合うハイスピードボウル。' },
  spire:      { tags: ['雲上の強横風', '天空ジャンプ'], summary: '雲を突き抜ける天空の尖塔。強風を読み切って飛び続けろ。' },
  aqueduct:   { tags: ['水しぶき', '高速水道橋'], summary: '霧と水しぶきを浴びて駆け抜ける高速空中水道橋。' },
  aurora:     { tags: ['オーロラ', '氷の天空橋'], summary: 'オーロラの下、氷と光の天空回廊を急バンクで駆ける極夜の橋。' },
  foundry:    { tags: ['プレスゲート', 'ターンテーブル'], summary: '連続ブーストで急坂を上り、開閉するプレスと回転床を抜ける。' },
  coral:      { tags: ['ウェーブ', 'サンゴ分岐'], summary: 'サンゴ礁の分岐で進路を選び、三つの波を乗り越える。' },
};
