import { isKartClass } from '../sim/kartClasses';
import { getTrack } from '../sim/tracks';
import type { GhostRecord } from './record';
import { validGhostData } from './storage';

const PREFIX = 'KC1:';
const FRAME_SEPARATOR = '\0';
export const MAX_SHARE_LENGTH = 64 * 1024;
type SharedGhost = { record: GhostRecord; label: string };

function base64url(binary: string): string {
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function utf8Binary(json: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(json)) binary += String.fromCharCode(byte);
  return binary;
}

function stripBidiControls(label: string): string {
  return label.replace(/\p{Bidi_Control}/gu, '');
}

export function encodeGhostShareCode(record: GhostRecord, label = ''): string {
  label = Array.from(stripBidiControls(label)).slice(0, 16).join('');
  const { frames, ...metadata } = record;
  try {
    const rawFrames = atob(frames);
    if (btoa(rawFrames) === frames) {
      // JSON cannot contain a literal NUL, so it marks the start of the raw frame bytes.
      const header = utf8Binary(JSON.stringify({ record: metadata, label }));
      return PREFIX + base64url(header + FRAME_SEPARATOR + rawFrames);
    }
  } catch { /* Preserve unreadable frame data for the decoder to reject. */ }
  return PREFIX + base64url(utf8Binary(JSON.stringify({ record, label })));
}

export function matchesGhostLayout(record: GhostRecord): boolean {
  return record.layout === (getTrack(record.trackId).def.layoutVersion ?? 1);
}

export function decodeGhostShareCode(input: string): SharedGhost | { error: string } {
  const invalid = { error: 'ゴーストコードを確認し、全文を貼り付けてください。' };
  if (typeof input !== 'string' || input.length > MAX_SHARE_LENGTH) return { error: '共有データは64KBまでです。' };
  try {
    const compact = input.replace(/\s+/g, '');
    const code = compact.startsWith(PREFIX) ? compact : new URL(input, 'https://localhost/').searchParams.get('ghost')?.replace(/\s+/g, '');
    if (!code?.startsWith(PREFIX)) return invalid;
    const payload = code.slice(PREFIX.length);
    if (!/^[A-Za-z0-9_-]+$/.test(payload)) return invalid;
    const binary = atob(payload.replaceAll('-', '+').replaceAll('_', '/'));
    if (base64url(binary) !== payload) return invalid;
    const separator = binary.indexOf(FRAME_SEPARATOR);
    const header = separator < 0 ? binary : binary.slice(0, separator);
    const bytes = Uint8Array.from(header, c => c.charCodeAt(0));
    const { record, label = '' } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (separator >= 0) record.frames = btoa(binary.slice(separator + 1));
    if (typeof label !== 'string') return invalid;
    const safeLabel = stripBidiControls(label);
    if (Array.from(safeLabel).length > 16 ||
      !validGhostData(record, 10) || record.ticks === 0 ||
      ('kartClass' in record && !isKartClass(record.kartClass))) return invalid;
    const ghost = record as GhostRecord;
    if (!matchesGhostLayout(ghost)) return { error: 'コースのバージョンが異なるため対戦できません。' };
    return { record: ghost, label: safeLabel };
  } catch { return invalid; }
}

export function buildGhostShareUrl(originAndPath: string, record: GhostRecord, label?: string): string {
  return originAndPath.split(/[?#]/)[0] + '?ghost=' + encodeGhostShareCode(record, label);
}

export function preferGhostCode(url: string): boolean {
  return url.length > 2000;
}
