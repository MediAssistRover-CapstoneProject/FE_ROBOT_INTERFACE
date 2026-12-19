export interface ClinicalRoomVisual {
  fill: string;
  selectedFill: string;
  stroke: string;
  selectedStroke: string;
  dotColor: string;
  categoryLabel: string;
}

type ClinicalCategoryKey =
  | 'EXAMINATION'
  | 'WARD'
  | 'WAITING_AREA'
  | 'GENERAL'
  | 'RESTROOM'
  | 'STORAGE'
  | 'PHARMACY'
  | 'EMERGENCY'
  | 'OTHER';

interface CategoryThemeSpec {
  categoryLabel: string;
  dotColor: string;
  light: { fill: string; stroke: string };
  dark: { fill: string; stroke: string };
}

const CATEGORY_THEMES: Record<ClinicalCategoryKey, CategoryThemeSpec> = {
  EXAMINATION: {
    categoryLabel: 'Phòng khám',
    dotColor: '#0D9488',
    light: { fill: 'rgba(20, 184, 166, 0.16)', stroke: '#0F766E' },
    dark: { fill: 'rgba(20, 184, 166, 0.24)', stroke: '#2DD4BF' },
  },
  WARD: {
    categoryLabel: 'Phòng bệnh',
    dotColor: '#6366F1',
    light: { fill: 'rgba(99, 102, 241, 0.14)', stroke: '#4338CA' },
    dark: { fill: 'rgba(129, 140, 248, 0.22)', stroke: '#818CF8' },
  },
  WAITING_AREA: {
    categoryLabel: 'Lễ tân & Chờ',
    dotColor: '#059669',
    light: { fill: 'rgba(16, 185, 129, 0.16)', stroke: '#047857' },
    dark: { fill: 'rgba(52, 211, 153, 0.22)', stroke: '#34D399' },
  },
  GENERAL: {
    categoryLabel: 'Đa khoa',
    dotColor: '#D97706',
    light: { fill: 'rgba(245, 158, 11, 0.16)', stroke: '#B45309' },
    dark: { fill: 'rgba(251, 191, 36, 0.22)', stroke: '#FBBF24' },
  },
  RESTROOM: {
    categoryLabel: 'Vệ sinh',
    dotColor: '#0284C7',
    light: { fill: 'rgba(14, 165, 233, 0.16)', stroke: '#0369A1' },
    dark: { fill: 'rgba(56, 189, 248, 0.22)', stroke: '#38BDF8' },
  },
  STORAGE: {
    categoryLabel: 'Kho & Hậu cần',
    dotColor: '#64748B',
    light: { fill: 'rgba(100, 116, 139, 0.16)', stroke: '#475569' },
    dark: { fill: 'rgba(148, 163, 184, 0.22)', stroke: '#94A3B8' },
  },
  PHARMACY: {
    categoryLabel: 'Nhà thuốc',
    dotColor: '#0891B2',
    light: { fill: 'rgba(6, 182, 212, 0.16)', stroke: '#0E7490' },
    dark: { fill: 'rgba(34, 211, 238, 0.22)', stroke: '#22D3EE' },
  },
  EMERGENCY: {
    categoryLabel: 'Cấp cứu',
    dotColor: '#E11D48',
    light: { fill: 'rgba(244, 63, 94, 0.16)', stroke: '#BE123C' },
    dark: { fill: 'rgba(251, 113, 133, 0.24)', stroke: '#FB7185' },
  },
  OTHER: {
    categoryLabel: 'Khu vực',
    dotColor: '#3B82F6',
    light: { fill: 'rgba(59, 130, 246, 0.14)', stroke: '#1D4ED8' },
    dark: { fill: 'rgba(96, 165, 250, 0.20)', stroke: '#60A5FA' },
  },
};

function resolveCategoryKey(
  roomType?: string | null,
  roomCode?: string | null,
): ClinicalCategoryKey {
  const code = (roomCode || '').trim().toUpperCase();
  const type = (roomType || '').trim().toUpperCase();

  if (code.includes('WC') || code.includes('RESTROOM') || code.includes('TOILET')) {
    return 'RESTROOM';
  }
  if (code.includes('KHO') || code.includes('STORAGE') || code.includes('SUPPLY')) {
    return 'STORAGE';
  }
  if (type === 'EXAMINATION' || type.includes('EXAM') || type.includes('LAB')) {
    return 'EXAMINATION';
  }
  if (type === 'WARD' || type.includes('INPATIENT')) {
    return 'WARD';
  }
  if (type === 'WAITING_AREA' || type.includes('RECEPTION') || type.includes('LOBBY')) {
    return 'WAITING_AREA';
  }
  if (type === 'PHARMACY' || type.includes('PHARMA')) {
    return 'PHARMACY';
  }
  if (type === 'EMERGENCY' || type.includes('ICU')) {
    return 'EMERGENCY';
  }
  if (type === 'GENERAL') {
    return 'GENERAL';
  }
  return 'OTHER';
}

/**
 * Resolves harmonized anti-glare hospital cartography colors (Mappedin / MazeMap style)
 * while preserving distinct semantic categories and clear selection highlights.
 */
export function resolveClinicalRoomStyle(params: {
  roomType?: string | null;
  rawColor?: string | null;
  roomCode?: string | null;
  isSelected?: boolean;
  isDark?: boolean;
}): ClinicalRoomVisual {
  const isDark = Boolean(params.isDark);
  const category = resolveCategoryKey(params.roomType, params.roomCode);
  const spec = CATEGORY_THEMES[category];

  const rawHex = (params.rawColor || '').trim();
  const hasValidHex = /^#[0-9a-f]{6}$/i.test(rawHex);
  const effectiveDotColor =
    category === 'OTHER' && hasValidHex ? rawHex : spec.dotColor;

  return {
    fill: isDark ? spec.dark.fill : spec.light.fill,
    selectedFill: isDark ? 'rgba(56, 189, 248, 0.34)' : 'rgba(37, 99, 235, 0.24)',
    stroke: isDark ? spec.dark.stroke : spec.light.stroke,
    selectedStroke: isDark ? '#38BDF8' : '#1D4ED8',
    dotColor: effectiveDotColor,
    categoryLabel: spec.categoryLabel,
  };
}

/**
 * Formats room names for clean clinical floorplan readability
 * (capitalizes lowercase labels, formats "x quang" -> "X quang", "sos" -> "SOS", keeps acronyms like "WC", "LT").
 */
export function formatRoomDisplayLabel(feature: {
  label?: string | null;
  roomName?: string | null;
  roomCode?: string | null;
}): string {
  const raw = (feature.label || feature.roomName || feature.roomCode || '').trim();
  if (!raw) return '';
  if (raw === raw.toUpperCase() && raw.length <= 5) {
    return raw;
  }
  const isCodeToken = /^[A-Z0-9_]+$/.test(raw) && raw.includes('_');
  if (isCodeToken) {
    return raw;
  }

  let formatted =
    raw === raw.toLowerCase()
      ? raw.charAt(0).toUpperCase() + raw.slice(1)
      : raw.charAt(0).toUpperCase() + raw.slice(1);

  formatted = formatted
    .replace(/\bx\s+quang\b/gi, 'X quang')
    .replace(/\bsos\b/gi, 'SOS')
    .replace(/\bwc\b/gi, 'WC')
    .replace(/\bmri\b/gi, 'MRI')
    .replace(/\bct\b/gi, 'CT');

  return formatted;
}

export interface RawMapPoint {
  x: number;
  y: number;
}

export interface RawPresentationFeatureLike {
  type: string;
  points: ReadonlyArray<RawMapPoint>;
}

/**
 * Snaps an approximate floorplan rotationDegrees to the true dominant orthogonal
 * orientation (0° / 90° mod) of walls and rooms in presentation coordinates.
 */
export function computeOrthogonalSnappedRotationDeg(params: {
  features: ReadonlyArray<RawPresentationFeatureLike>;
  resolutionMPerPixel: number;
  heightPx: number;
  baseRotationDeg: number;
}): number {
  const res = Math.max(params.resolutionMPerPixel || 0.025, 1e-6);
  const heightPx = params.heightPx;
  let sumSin4 = 0;
  let sumCos4 = 0;
  let totalWeight = 0;

  for (const feature of params.features) {
    if (feature.type !== 'WALL' && feature.type !== 'ROOM') continue;
    const pts = feature.points;
    if (!pts || pts.length < 2) continue;

    const segCount = feature.type === 'ROOM' && pts.length >= 3 ? pts.length : pts.length - 1;
    const baseWeight = feature.type === 'WALL' ? 2.5 : 1.0;

    for (let i = 0; i < segCount; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (!a || !b) continue;
      const du = (b.x - a.x) / res;
      const dv = (heightPx - b.y / res) - (heightPx - a.y / res);
      const len = Math.hypot(du, dv);
      if (!Number.isFinite(len) || len < 4) continue;

      const ang = Math.atan2(dv, du);
      const w = baseWeight * len;
      sumSin4 += w * Math.sin(4 * ang);
      sumCos4 += w * Math.cos(4 * ang);
      totalWeight += w;
    }
  }

  if (totalWeight <= 0) {
    return params.baseRotationDeg;
  }

  const domDeg = ((0.25 * Math.atan2(sumSin4, sumCos4)) * 180) / Math.PI;
  const baseTarget = -domDeg;
  const k = Math.round((params.baseRotationDeg - baseTarget) / 90);
  const snapped = baseTarget + k * 90;

  return Math.abs(snapped - params.baseRotationDeg) <= 12
    ? snapped
    : params.baseRotationDeg;
}

export interface RotatedPolylineInput {
  type: string;
  closed?: boolean;
  points: ReadonlyArray<RawMapPoint>;
}

interface AxisSample {
  v: number;
  w: number;
}

interface AxisCluster {
  sumWV: number;
  sumW: number;
  min: number;
  max: number;
  mean: number;
}

function build1DAxisSnapper(samples: AxisSample[], tol: number): (val: number) => number {
  if (samples.length === 0) {
    return (val: number) => val;
  }

  const sorted = [...samples].sort((a, b) => a.v - b.v);
  const clusters: AxisCluster[] = [];

  for (const item of sorted) {
    const last = clusters[clusters.length - 1];
    if (!last || item.v - last.max > tol || item.v - last.mean > tol * 1.35) {
      clusters.push({
        sumWV: item.v * item.w,
        sumW: item.w,
        min: item.v,
        max: item.v,
        mean: item.v,
      });
    } else {
      last.sumWV += item.v * item.w;
      last.sumW += item.w;
      last.max = item.v;
      last.mean = last.sumWV / last.sumW;
    }
  }

  return (val: number) => {
    let best: number | null = null;
    let bestDist = Infinity;
    for (const c of clusters) {
      if (val >= c.min - 0.01 && val <= c.max + 0.01) {
        return c.mean;
      }
      const d = Math.min(
        Math.abs(val - c.min),
        Math.abs(val - c.max),
        Math.abs(val - c.mean),
      );
      if (d <= tol && d < bestDist) {
        bestDist = d;
        best = c.mean;
      }
    }
    return best !== null ? best : val;
  };
}

/**
 * Rectifies slightly skewed freehand wall/room coordinates along orthogonal X/Y axes
 * while leaving intentional diagonal doorway chamfers (>16°) untouched.
 */
export function createOrthogonalAxisSnapper(params: {
  rotatedPolylines: ReadonlyArray<RotatedPolylineInput>;
  spanX: number;
  spanY: number;
}): { snapX: (x: number) => number; snapY: (y: number) => number } {
  const xSamples: AxisSample[] = [];
  const ySamples: AxisSample[] = [];
  const tan16 = Math.tan((16 * Math.PI) / 180);

  for (const poly of params.rotatedPolylines) {
    const pts = poly.points;
    if (!pts || pts.length < 2) continue;
    const isClosed = Boolean(poly.closed) && pts.length >= 3;
    const segCount = isClosed ? pts.length : pts.length - 1;
    const baseWeight = poly.type === 'WALL' ? 2.0 : 1.0;

    for (let i = 0; i < segCount; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (!a || !b) continue;
      const dx = Math.abs(b.x - a.x);
      const dy = Math.abs(b.y - a.y);
      const len = Math.hypot(dx, dy);
      if (!Number.isFinite(len) || len < 2) continue;

      const w = baseWeight * len;
      if (dx <= dy * tan16) {
        xSamples.push({ v: a.x, w }, { v: b.x, w });
      }
      if (dy <= dx * tan16) {
        ySamples.push({ v: a.y, w }, { v: b.y, w });
      }
    }
  }

  const tolX = Math.max(2.4, Math.min(5.5, params.spanX * 0.034));
  const tolY = Math.max(2.2, Math.min(4.4, params.spanY * 0.031));

  return {
    snapX: build1DAxisSnapper(xSamples, tolX),
    snapY: build1DAxisSnapper(ySamples, tolY),
  };
}

export interface RoomLabelLayout {
  lines: string[];
  fontPx: number;
  lineHeightPx: number;
  badgeWidth: number;
  badgeHeight: number;
}

function splitLabelIntoTwoBalancedLines(text: string): [string, string] | null {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;

  let bestSplit: [string, string] | null = null;
  let bestMaxLen = Infinity;

  for (let i = 1; i < words.length; i++) {
    const l1 = words.slice(0, i).join(' ');
    const l2 = words.slice(i).join(' ');
    const score = Math.max(l1.length, l2.length);
    if (score < bestMaxLen) {
      bestMaxLen = score;
      bestSplit = [l1, l2];
    }
  }
  return bestSplit;
}

/**
 * Fits a 1-line or 2-line room badge cleanly inside a room bounding box
 * without overflowing walls or colliding with adjacent rooms.
 */
export function layoutRoomLabelInBox(params: {
  label: string;
  boxWidth: number;
  boxHeight: number;
  maxFontPx?: number;
}): RoomLabelLayout {
  const formatted = formatRoomDisplayLabel({ label: params.label });
  const maxFont = params.maxFontPx ?? 6.2;
  const usableW = Math.max(8, params.boxWidth * 0.88);
  const usableH = Math.max(6, params.boxHeight * 0.78);
  const charWidthFactor = 0.60;
  const padXFactor = 1.25; // horizontal pill padding relative to fontPx
  const lineHeightFactor = 1.18;
  const padYFactor = 0.68;

  const evaluateCandidate = (lines: string[]) => {
    const maxChars = Math.max(1, ...lines.map((l) => l.length));
    const widthLimitFont = usableW / (maxChars * charWidthFactor + padXFactor);
    const heightLimitFont = usableH / (lines.length * lineHeightFactor + padYFactor);
    const fontPx = Math.max(2.4, Math.min(maxFont, widthLimitFont, heightLimitFont));
    const lineHeightPx = fontPx * lineHeightFactor;
    const badgeWidth = Math.min(
      usableW,
      Math.max(fontPx * 2.4, maxChars * fontPx * charWidthFactor + fontPx * padXFactor),
    );
    const badgeHeight = Math.min(
      usableH,
      lines.length * lineHeightPx + fontPx * padYFactor,
    );
    return { lines, fontPx, lineHeightPx, badgeWidth, badgeHeight };
  };

  const single = evaluateCandidate([formatted]);
  const split = splitLabelIntoTwoBalancedLines(formatted);
  if (!split) {
    return single;
  }

  // Prefer single line only if it doesn't have to shrink significantly (< 82% of maxFont)
  if (single.fontPx >= maxFont * 0.82 && formatted.length <= 10) {
    return single;
  }

  const twoLine = evaluateCandidate(split);
  return twoLine.fontPx > single.fontPx * 1.05 ? twoLine : single;
}

const SCALE_CANDIDATES_M = [0.25, 0.5, 1, 2, 5, 10, 20];

/**
 * Computes a clean metric scale bar fitted inside the rendered floorplan viewport.
 */
export function computeMapScaleBar(params: {
  resolutionMPerPixel: number;
  viewWidth: number;
  canvasWidthPx: number;
  maxWidthPx?: number;
}): { meters: number; label: string; widthPx: number } | null {
  const { resolutionMPerPixel, viewWidth, canvasWidthPx, maxWidthPx = 92 } = params;
  if (
    !Number.isFinite(resolutionMPerPixel) ||
    resolutionMPerPixel <= 0 ||
    !Number.isFinite(viewWidth) ||
    viewWidth <= 0 ||
    !Number.isFinite(canvasWidthPx) ||
    canvasWidthPx <= 0 ||
    maxWidthPx < 30
  ) {
    return null;
  }

  const pxPerMeter = canvasWidthPx / (viewWidth * resolutionMPerPixel);
  if (!Number.isFinite(pxPerMeter) || pxPerMeter <= 0) {
    return null;
  }

  let bestMeters: number | null = null;
  let bestWidthPx = 0;

  for (const stepM of SCALE_CANDIDATES_M) {
    const wPx = stepM * pxPerMeter;
    if (wPx >= 32 && wPx <= maxWidthPx) {
      bestMeters = stepM;
      bestWidthPx = wPx;
    }
  }

  if (bestMeters === null) {
    const smallestW = SCALE_CANDIDATES_M[0]! * pxPerMeter;
    if (smallestW <= maxWidthPx && smallestW >= 18) {
      bestMeters = SCALE_CANDIDATES_M[0]!;
      bestWidthPx = smallestW;
    } else {
      return null;
    }
  }

  const label =
    bestMeters < 1
      ? `${Math.round(bestMeters * 100)} cm`
      : `${Number.isInteger(bestMeters) ? bestMeters : Number(bestMeters.toFixed(1))} m`;

  return {
    meters: bestMeters,
    label,
    widthPx: Math.round(bestWidthPx),
  };
}

export interface FittedMapBox {
  width: number;
  height: number;
}

/**
 * Fits a map viewBox strictly isotropically inside a viewport (1:1 aspect ratio,
 * identical horizontal and vertical screen px per map unit).
 */
export function computeIsotropicFittedBox(params: {
  viewportWidth: number;
  viewportHeight: number;
  viewWidth: number;
  viewHeight: number;
  paddingPx?: number;
}): FittedMapBox | null {
  const paddingPx = params.paddingPx ?? 8;
  if (
    !Number.isFinite(params.viewportWidth) ||
    !Number.isFinite(params.viewportHeight) ||
    !Number.isFinite(params.viewWidth) ||
    !Number.isFinite(params.viewHeight) ||
    !Number.isFinite(paddingPx) ||
    paddingPx < 0 ||
    params.viewWidth <= 0 ||
    params.viewHeight <= 0
  ) {
    return null;
  }

  const availW = params.viewportWidth - paddingPx;
  const availH = params.viewportHeight - paddingPx;
  if (availW <= 0 || availH <= 0) {
    return null;
  }

  const scale = Math.min(availW / params.viewWidth, availH / params.viewHeight);
  if (!Number.isFinite(scale) || scale <= 0) {
    return null;
  }

  return {
    width: params.viewWidth * scale,
    height: params.viewHeight * scale,
  };
}
