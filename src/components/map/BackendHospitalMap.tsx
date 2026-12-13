import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Svg, {
  Circle,
  Defs,
  G,
  Line,
  LinearGradient,
  Pattern,
  Polygon,
  Polyline,
  Rect,
  Stop,
  Text as SvgText,
} from 'react-native-svg';
import Ionicons from '@expo/vector-icons/Ionicons';
import { API_BASE_URL } from '../../services/api/config';
import { RobotBatteryBadge } from '../RobotBatteryBadge';
import { NavigationGuidanceBanner } from './NavigationGuidanceBanner';
import {
  computeMapScaleBar,
  computeOrthogonalSnappedRotationDeg,
  createOrthogonalAxisSnapper,
  formatRoomDisplayLabel,
  layoutRoomLabelInBox,
  resolveClinicalRoomStyle,
} from './mapPalette';
import {
  NavigationGuidanceResult,
  guidanceSymbol,
} from '../../features/navigation/navigationGuidance';
import {
  PoseInterpolator,
  RenderedPoseState,
  parseFiniteCoord,
  parseFiniteYaw,
} from '../../features/navigation/poseInterpolation';
import {
  analyzeSlamMapGeometry,
  decodePngGrayscale,
  SlamAutoAlignResult,
} from './slamMapAutoAlign';

export interface MapRobotPose {
  robotId?: string;
  mapId?: string;
  xM: number;
  yM: number;
  yawRad: number;
  fresh?: boolean;
  capturedAt?: string | null;
  receivedAt?: string | null;
  localizationConfidence?: number;
  navigationSessionId?: string | null;
  initializationRevision?: number | null;
}

export interface MapPlanPoint {
  xM: number;
  yM: number;
}

export interface MapResponse {
  mapId: string;
  floorId?: string;
  mapCode?: string;
  versionNo?: number;
  mapName: string;
  status?: string;
  createdAt?: string;
  updatedAt?: string;
  widthM?: number;
  heightM?: number;
  resolutionMPerPixel?: number;
  originXM?: number;
  originYM?: number;
  originYawRad?: number;
}

export interface ZoneDto {
  zoneId?: string;
  mapId?: string;
  zoneCode: string;
  zoneName?: string;
  zoneType: 'KEEP_OUT' | 'SPEED' | 'RESTRICTED' | 'NORMAL' | string;
  polygonJson: any;
  speedLimitMps?: number | null;
  active?: boolean;
}

export interface EndpointResponse {
  endpointId?: string;
  mapId?: string;
  zoneId?: string;
  endpointCode: string;
  endpointName?: string;
  endpointType?: string;
  xM?: number;
  yM?: number;
  yawRad?: number;
  active?: boolean;
}

export interface PresentationPoint {
  x: number;
  y: number;
}

export interface PresentationFeature {
  id: string;
  type: 'ROOM' | 'WALL' | 'CORRIDOR' | 'DOOR' | 'LABEL' | 'LANDMARK' | string;
  label?: string;
  color?: string;
  points: PresentationPoint[];
  lineWidthM?: number;
  fontSizeM?: number;
  endpointId?: string | null;
  endpointName?: string | null;
  roomId?: string | null;
  roomCode?: string | null;
  roomName?: string | null;
  roomType?: string | null;
  departmentCode?: string | null;
  roomDescription?: string | null;
  roomPublicVisible?: boolean | null;
}

export interface PresentationSource {
  mapId?: string;
  assetHash?: string;
  widthM?: number;
  heightM?: number;
  resolutionMPerPixel?: number;
  originXM?: number;
  originYM?: number;
  originYawRad?: number;
  frameId?: string;
  widthPx?: number;
  heightPx?: number;
}

export interface PresentationDocument {
  schemaVersion?: number;
  backgroundColor?: string;
  rotationDegrees?: number;
  features: PresentationFeature[];
  source?: PresentationSource | null;
}

function intersectRayPolygonSpan(
  pts: ReadonlyArray<{ x: number; y: number }>,
  axis: 'x' | 'y',
  fixedCoord: number,
): [number, number] | null {
  if (pts.length < 3) return null;
  const hits: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (!a || !b) continue;
    const u1 = axis === 'x' ? a.x : a.y;
    const v1 = axis === 'x' ? a.y : a.x;
    const u2 = axis === 'x' ? b.x : b.y;
    const v2 = axis === 'x' ? b.y : b.x;
    if ((u1 <= fixedCoord && u2 > fixedCoord) || (u2 <= fixedCoord && u1 > fixedCoord)) {
      const t = (fixedCoord - u1) / (u2 - u1);
      hits.push(v1 + t * (v2 - v1));
    }
  }
  if (hits.length < 2) return null;
  hits.sort((a, b) => a - b);
  return [hits[0]!, hits[hits.length - 1]!];
}

function computePolygonLabelBox(pts: ReadonlyArray<{ x: number; y: number }>): {
  cx: number;
  cy: number;
  width: number;
  height: number;
} {
  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxY = Math.max(...pts.map((p) => p.y));
  const bboxW = Math.max(10, maxX - minX);
  const bboxH = Math.max(10, maxY - minY);
  const avgX = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const avgY = pts.reduce((s, p) => s + p.y, 0) / pts.length;

  const vSpan = intersectRayPolygonSpan(pts, 'x', avgX);
  const cy = vSpan ? (vSpan[0] + vSpan[1]) / 2 : avgY;
  const hAtCx = vSpan ? Math.max(8, vSpan[1] - vSpan[0]) : bboxH;

  const hSpan = intersectRayPolygonSpan(pts, 'y', cy);
  const cx = hSpan ? (hSpan[0] + hSpan[1]) / 2 : avgX;
  const wAtCy = hSpan ? Math.max(8, hSpan[1] - hSpan[0]) : bboxW;

  return {
    cx,
    cy,
    width: Math.min(bboxW, wAtCy),
    height: Math.min(bboxH, hAtCx),
  };
}

export interface BackendHospitalMapProps {
  map: MapResponse;
  metadata?: Record<string, any> | null;
  endpoints: EndpointResponse[];
  zones: ZoneDto[];
  presentation?: PresentationDocument | null;
  token?: string | null;
  selectedEndpointId?: string | null;
  highlightedRoomKey?: string | null;
  onSelectEndpoint?: (endpoint: EndpointResponse) => void;
  robotPose?: MapRobotPose | null;
  isPoseLive?: boolean;
  poseEpoch?: number;
  plannedPath?: MapPlanPoint[] | null;
  customImageUrl?: string;
  guidance?: NavigationGuidanceResult | null;
  onStopEscort?: () => void;
  isStoppingEscort?: boolean;
  onAutoAlignReady?: (align: SlamAutoAlignResult | null) => void;
  interactive?: boolean;
  skipImageFetch?: boolean;
  showMapChrome?: boolean;
  robotBatteryPercent?: number | null;
}

interface MapPoint {
  x: number;
  y: number;
}

type MapThemeMode = 'clinical_light' | 'clinical_dark';

const readPoint = (value: any): MapPoint | null => {
  if (Array.isArray(value) && value.length >= 2) {
    const x = Number(value[0]);
    const y = Number(value[1]);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  if (value && typeof value === 'object') {
    const x = Number(value.xM ?? value.x_m ?? value.x ?? value.lng);
    const y = Number(value.yM ?? value.y_m ?? value.y ?? value.lat);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  return null;
};

const readPolygon = (polygonJson: unknown): MapPoint[] => {
  if (!polygonJson) return [];

  let value: any = polygonJson;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }

  const candidates =
    value?.type === 'Polygon'
      ? value.coordinates?.[0]
      : value?.points ?? value?.vertices ?? value?.coordinates ?? value;

  if (!Array.isArray(candidates)) return [];
  return candidates.map(readPoint).filter((point): point is MapPoint => point !== null);
};

export const BackendHospitalMap: React.FC<BackendHospitalMapProps> = ({
  map,
  metadata,
  endpoints,
  zones,
  presentation,
  token,
  selectedEndpointId,
  highlightedRoomKey,
  onSelectEndpoint,
  robotPose,
  isPoseLive = false,
  poseEpoch,
  plannedPath,
  customImageUrl,
  guidance,
  onStopEscort,
  isStoppingEscort,
  onAutoAlignReady,
  interactive = true,
  skipImageFetch = false,
  showMapChrome = true,
  robotBatteryPercent,
}) => {
  const [isLoadingImage, setIsLoadingImage] = useState(true);
  const [imageFailed, setImageFailed] = useState(false);
  const [webMapImage, setWebMapImage] = useState<{ source: string; token?: string | null; uri: string } | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number } | null>(null);
  const [autoAlign, setAutoAlign] = useState<SlamAutoAlignResult | null>(null);
  const [mapTheme, setMapTheme] = useState<MapThemeMode>('clinical_light');
  const isDark = mapTheme === 'clinical_dark';

  const presDoc = useMemo<PresentationDocument | null>(() => {
    if (!presentation) return null;
    const rawAny = presentation as any;
    const doc = rawAny.document ?? presentation;
    if (!doc || !Array.isArray(doc.features) || doc.features.length === 0) return null;
    const src: PresentationSource | null = rawAny.source ?? doc.source ?? null;
    if (src?.mapId && map.mapId && src.mapId !== map.mapId) {
      return null;
    }
    return {
      ...doc,
      source: src,
    };
  }, [map.mapId, presentation]);

  const presSource = presDoc?.source ?? null;

  const presentationFeatures = useMemo(() => {
    if (!presDoc?.features) return [];
    return presDoc.features.filter(
      (f) => Array.isArray(f.points) && f.points.length > 0
    );
  }, [presDoc]);

  const hasPresentation = presentationFeatures.length > 0;

  const imageUrl = useMemo(() => {
    if (customImageUrl) return customImageUrl;
    if (metadata?.image_url && typeof metadata.image_url === 'string') {
      return metadata.image_url;
    }
    return `${API_BASE_URL}/api/v1/maps/${encodeURIComponent(map.mapId)}/image.png`;
  }, [customImageUrl, map.mapId, metadata?.image_url]);

  const needsAuthenticatedWebImage =
    Platform.OS === 'web' && Boolean(token) && imageUrl.startsWith(`${API_BASE_URL}/api/v1/maps/`);
  const mapImageSource = useMemo(() => {
    if (needsAuthenticatedWebImage) {
      return webMapImage?.source === imageUrl && webMapImage.token === token
        ? { uri: webMapImage.uri }
        : null;
    }
    return {
      uri: imageUrl,
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    };
  }, [imageUrl, needsAuthenticatedWebImage, token, webMapImage]);

  useEffect(() => {
    setWebMapImage(null);
    // Nếu đã có sơ đồ vector /presentation hoặc đang chờ loadMapPackage thì không tải image.png thừa
    if (hasPresentation || skipImageFetch) {
      setIsLoadingImage(false);
      return;
    }

    let cancelled = false;
    let webImageUri: string | undefined;
    setIsLoadingImage(true);
    setImageFailed(false);
    setNaturalSize(null);
    setAutoAlign(null);

    // Tải binary PNG để tự động nhận diện góc nghiêng viền tường SLAM
    const analyzeMapBinary = async () => {
      try {
        const res = await fetch(imageUrl, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) {
          if (!cancelled && needsAuthenticatedWebImage) setImageFailed(true);
          return;
        }
        const buffer = await res.arrayBuffer();
        if (cancelled) return;
        if (needsAuthenticatedWebImage) {
          // Ảnh HTML không thể dùng header Bearer của React Native Image.
          webImageUri = URL.createObjectURL(new Blob([buffer], { type: 'image/png' }));
          setWebMapImage({ source: imageUrl, token, uri: webImageUri });
        }
        const decoded = decodePngGrayscale(new Uint8Array(buffer));
        if (!decoded || cancelled) return;

        setNaturalSize({ width: decoded.width, height: decoded.height });
        const aligned = analyzeSlamMapGeometry(decoded.width, decoded.height, decoded.gray);
        if (!cancelled) {
          setAutoAlign(aligned);
          onAutoAlignReady?.(aligned);
          setIsLoadingImage(false);
        }
      } catch {
        if (!cancelled && needsAuthenticatedWebImage) {
          setImageFailed(true);
        } else if (!cancelled && imageUrl && typeof Image.getSizeWithHeaders === 'function') {
          Image.getSizeWithHeaders(
            imageUrl,
            token ? { Authorization: `Bearer ${token}` } : {},
            (width, height) => {
              if (!cancelled && width > 0 && height > 0) {
                setNaturalSize({ width, height });
              }
              if (!cancelled) setIsLoadingImage(false);
            },
            () => {
              if (!cancelled) setIsLoadingImage(false);
            }
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoadingImage(false);
        }
      }
    };

    analyzeMapBinary();

    return () => {
      cancelled = true;
      if (webImageUri) URL.revokeObjectURL(webImageUri);
    };
  }, [hasPresentation, imageUrl, map.mapId, needsAuthenticatedWebImage, skipImageFetch, token]);

  const visibleEndpoints = useMemo(
    () =>
      endpoints.filter(
        (endpoint) =>
          endpoint.mapId === map.mapId &&
          endpoint.active !== false &&
          Number.isFinite(Number(endpoint.xM)) &&
          Number.isFinite(Number(endpoint.yM))
      ),
    [endpoints, map.mapId]
  );

  const visibleZones = useMemo(
    () =>
      zones
        .filter((zone) => zone.mapId === map.mapId && zone.active !== false)
        .map((zone) => ({ zone, points: readPolygon(zone.polygonJson) }))
        .filter(({ points }) => points.length >= 3),
    [map.mapId, zones]
  );

  const validPlannedPath = useMemo(() => {
    if (!Array.isArray(plannedPath) || plannedPath.length < 2) return null;
    const pts = plannedPath
      .map((p: any) => ({
        xM: Number(p?.xM ?? p?.x_m ?? p?.x),
        yM: Number(p?.yM ?? p?.y_m ?? p?.y),
      }))
      .filter((p) => Number.isFinite(p.xM) && Number.isFinite(p.yM));
    return pts.length >= 2 ? pts : null;
  }, [plannedPath]);

  const validRobotPose = useMemo(() => {
    if (!robotPose) return null;
    const xM = parseFiniteCoord(robotPose.xM);
    const yM = parseFiniteCoord(robotPose.yM);
    if (xM === null || yM === null) return null;
    return {
      ...robotPose,
      xM,
      yM,
      yawRad: parseFiniteYaw(robotPose.yawRad, 0),
    };
  }, [robotPose]);

  const poseInterpolatorRef = useRef<PoseInterpolator | null>(null);
  if (!poseInterpolatorRef.current) {
    poseInterpolatorRef.current = new PoseInterpolator();
  }
  const [interpolatedRobotPose, setInterpolatedRobotPose] = useState<RenderedPoseState | null>(null);

  useEffect(() => {
    const interpolator = poseInterpolatorRef.current!;
    let rafId: number | null = null;
    let cancelled = false;

    const initial = interpolator.pushSample(validRobotPose, {
      isPoseLive,
      nowMs: Date.now(),
      poseEpoch,
      navigationSessionId: validRobotPose?.navigationSessionId,
      initializationRevision: validRobotPose?.initializationRevision,
    });
    setInterpolatedRobotPose(initial);

    if (
      !validRobotPose ||
      !isPoseLive ||
      !interpolator.isAnimating(Date.now()) ||
      typeof requestAnimationFrame !== 'function'
    ) {
      return;
    }

    const tick = () => {
      if (cancelled) return;
      const nowMs = Date.now();
      const sampled = interpolator.sampleAt(nowMs);
      setInterpolatedRobotPose(sampled);
      if (interpolator.isAnimating(nowMs)) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
    };
  }, [isPoseLive, poseEpoch, validRobotPose]);

  const markerRobotPose = validRobotPose ? (interpolatedRobotPose ?? validRobotPose) : null;

  const geometry = useMemo(() => {
    const resolution = Math.max(
      Number(
        (hasPresentation ? presSource?.resolutionMPerPixel : undefined) ??
          metadata?.resolution ??
          metadata?.resolution_m_per_pixel ??
          metadata?.resolutionMPerPixel ??
          map.resolutionMPerPixel
      ) || 0.025,
      0.000001
    );

    const metaWidthPx = Number(
      metadata?.width_px ?? metadata?.widthPx ?? metadata?.imageWidthPx ?? metadata?.width
    );
    const metaHeightPx = Number(
      metadata?.height_px ?? metadata?.heightPx ?? metadata?.imageHeightPx ?? metadata?.height
    );

    const pixelWidth = Math.max(
      1,
      (hasPresentation && presSource?.widthPx && presSource.widthPx > 0 ? presSource.widthPx : 0) ||
        (autoAlign?.width && autoAlign.width > 0 ? autoAlign.width : 0) ||
        (metaWidthPx > 0 ? metaWidthPx : 0) ||
        (naturalSize?.width && naturalSize.width > 0 ? naturalSize.width : 0) ||
        (Number(map.widthM) > 0 ? Number(map.widthM) / resolution : 1)
    );
    const pixelHeight = Math.max(
      1,
      (hasPresentation && presSource?.heightPx && presSource.heightPx > 0 ? presSource.heightPx : 0) ||
        (autoAlign?.height && autoAlign.height > 0 ? autoAlign.height : 0) ||
        (metaHeightPx > 0 ? metaHeightPx : 0) ||
        (naturalSize?.height && naturalSize.height > 0 ? naturalSize.height : 0) ||
        (Number(map.heightM) > 0 ? Number(map.heightM) / resolution : 1)
    );

    const origin = Array.isArray(metadata?.origin) ? metadata.origin : [];
    const originX =
      Number(
        (hasPresentation ? presSource?.originXM : undefined) ??
          metadata?.origin_x_m ??
          metadata?.originXM ??
          metadata?.originX ??
          origin[0] ??
          map.originXM
      ) || 0;
    const originY =
      Number(
        (hasPresentation ? presSource?.originYM : undefined) ??
          metadata?.origin_y_m ??
          metadata?.originYM ??
          metadata?.originY ??
          origin[1] ??
          map.originYM
      ) || 0;
    const originYaw =
      Number(
        (hasPresentation ? presSource?.originYawRad : undefined) ??
          metadata?.origin_yaw_rad ??
          metadata?.originYawRad ??
          metadata?.originYaw ??
          metadata?.yaw ??
          origin[2] ??
          map.originYawRad
      ) || 0;
    const cosO = Math.cos(originYaw);
    const sinO = Math.sin(originYaw);

    // Tự động căn thẳng trục ngang/dọc theo góc tường thật khi có sơ đồ presentation
    const docRotation = presDoc?.rotationDegrees;
    const rawBaseRotation =
      hasPresentation && typeof docRotation === 'number' && Number.isFinite(docRotation)
        ? docRotation
        : autoAlign
        ? autoAlign.rotationDeg
        : -4.5;
    const rotationDeg = hasPresentation
      ? computeOrthogonalSnappedRotationDeg({
          features: presentationFeatures,
          resolutionMPerPixel: resolution,
          heightPx: pixelHeight,
          baseRotationDeg: rawBaseRotation,
        })
      : rawBaseRotation;
    const rotationRad = (rotationDeg * Math.PI) / 180;
    const cosR = Math.cos(rotationRad);
    const sinR = Math.sin(rotationRad);

    const uvToRotatedCenter = (u: number, v: number) => {
      const relU = u - pixelWidth / 2;
      const relV = v - pixelHeight / 2;
      return {
        rx: cosR * relU - sinR * relV,
        ry: sinR * relU + cosR * relV,
        rawU: u,
        rawV: v,
      };
    };

    const worldToRotatedCenter = (point: MapPoint) => {
      const dx = point.x - originX;
      const dy = point.y - originY;
      const u = (cosO * dx + sinO * dy) / resolution;
      const v = pixelHeight - (-sinO * dx + cosO * dy) / resolution;
      return uvToRotatedCenter(u, v);
    };

    // Tọa độ trong presentation/published là mét tương đối từ góc gốc bản đồ (dx, dy)
    const presentationToRotatedCenter = (point: MapPoint) => {
      const u = point.x / resolution;
      const v = pixelHeight - point.y / resolution;
      return uvToRotatedCenter(u, v);
    };

    const rotatedPresentation = hasPresentation
      ? presentationFeatures.map((feature) => ({
          type: feature.type,
          closed: feature.type === 'ROOM' || feature.type === 'CORRIDOR',
          points: feature.points.map((p) => {
            const { rx, ry } = presentationToRotatedCenter(p);
            return { x: rx, y: ry };
          }),
        }))
      : [];

    let rawPresSpanX = 120;
    let rawPresSpanY = 120;
    if (rotatedPresentation.length > 0) {
      let rXMin = Infinity;
      let rXMax = -Infinity;
      let rYMin = Infinity;
      let rYMax = -Infinity;
      rotatedPresentation.forEach((f) => {
        f.points.forEach((p) => {
          if (p.x < rXMin) rXMin = p.x;
          if (p.x > rXMax) rXMax = p.x;
          if (p.y < rYMin) rYMin = p.y;
          if (p.y > rYMax) rYMax = p.y;
        });
      });
      if (Number.isFinite(rXMin) && Number.isFinite(rXMax)) {
        rawPresSpanX = Math.max(10, rXMax - rXMin);
      }
      if (Number.isFinite(rYMin) && Number.isFinite(rYMax)) {
        rawPresSpanY = Math.max(10, rYMax - rYMin);
      }
    }

    // Chuẩn hóa các góc tường/phòng vẽ tay hơi lệch thành hình chữ nhật ngay ngắn
    const snapper = hasPresentation
      ? createOrthogonalAxisSnapper({
          rotatedPolylines: rotatedPresentation,
          spanX: rawPresSpanX,
          spanY: rawPresSpanY,
        })
      : { snapX: (v: number) => v, snapY: (v: number) => v };

    let xMin = hasPresentation ? Infinity : autoAlign ? autoAlign.xMin : -pixelWidth * 0.45;
    let xMax = hasPresentation ? -Infinity : autoAlign ? autoAlign.xMax : pixelWidth * 0.45;
    let yMin = hasPresentation ? Infinity : autoAlign ? autoAlign.yMin : -pixelHeight * 0.42;
    let yMax = hasPresentation ? -Infinity : autoAlign ? autoAlign.yMax : pixelHeight * 0.42;

    const expandRotated = (rx: number, ry: number, margin = 6) => {
      if (rx - margin < xMin) xMin = rx - margin;
      if (rx + margin > xMax) xMax = rx + margin;
      if (ry - margin < yMin) yMin = ry - margin;
      if (ry + margin > yMax) yMax = ry + margin;
    };

    if (hasPresentation) {
      rotatedPresentation.forEach((feature) => {
        feature.points.forEach((p) => {
          expandRotated(snapper.snapX(p.x), snapper.snapY(p.y), 1.5);
        });
      });
    }

    const expandWithPoint = (pt: MapPoint, margin = 3) => {
      const { rx, ry } = worldToRotatedCenter(pt);
      expandRotated(rx, ry, margin);
    };

    visibleEndpoints.forEach((ep) =>
      expandWithPoint({ x: Number(ep.xM), y: Number(ep.yM) }, 4)
    );
    visibleZones.forEach(({ points }) => points.forEach((p) => expandWithPoint(p, 3)));
    if (validRobotPose) {
      expandWithPoint({ x: validRobotPose.xM, y: validRobotPose.yM }, 5);
    }
    if (validPlannedPath) {
      validPlannedPath.forEach((pt) => expandWithPoint({ x: pt.xM, y: pt.yM }, 4));
    }

    if (!Number.isFinite(xMin) || !Number.isFinite(xMax)) {
      xMin = -pixelWidth * 0.45;
      xMax = pixelWidth * 0.45;
    }
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      yMin = -pixelHeight * 0.42;
      yMax = pixelHeight * 0.42;
    }

    // Lề gọn cân đối để sơ đồ phủ tối đa diện tích khung hiển thị
    const rawSpanX = Math.max(10, xMax - xMin);
    const rawSpanY = Math.max(10, yMax - yMin);
    const padX = Math.max(3, rawSpanX * 0.032);
    const padY = Math.max(3, rawSpanY * 0.032);
    xMin -= padX;
    xMax += padX;
    yMin -= padY;
    yMax += padY;

    const baseViewWidth = Math.max(10, xMax - xMin);
    const baseViewHeight = Math.max(10, yMax - yMin);
    const naturalAspect = baseViewWidth / baseViewHeight;
    const availW = viewportSize && viewportSize.width > 12 ? viewportSize.width - 8 : 0;
    const availH = viewportSize && viewportSize.height > 12 ? viewportSize.height - 8 : 0;
    const containerAspect = availW > 0 && availH > 0 ? availW / availH : naturalAspect;

    // Mở rộng chiều ngang sơ đồ vector theo khung landscape tablet để tận dụng khoảng trống hai bên
    const stretchX =
      hasPresentation && containerAspect > naturalAspect
        ? Math.min(1.65, Math.max(1, containerAspect / naturalAspect))
        : 1;

    const viewWidth = baseViewWidth * stretchX;
    const viewHeight = baseViewHeight;

    const toViewPixel = (point: MapPoint) => {
      const { rx, ry, rawU, rawV } = worldToRotatedCenter(point);
      return {
        x: (rx - xMin) * stretchX,
        y: ry - yMin,
        rawU,
        rawV,
      };
    };

    const presentationToViewPixel = (point: MapPoint) => {
      const { rx, ry, rawU, rawV } = presentationToRotatedCenter(point);
      const sx = snapper.snapX(rx);
      const sy = snapper.snapY(ry);
      return {
        x: (sx - xMin) * stretchX,
        y: sy - yMin,
        rawU,
        rawV,
      };
    };

    const toViewHeadingRad = (yawRad: number) => {
      const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
      const theta = -(safeYaw - originYaw) + rotationRad;
      return stretchX === 1
        ? theta
        : Math.atan2(Math.sin(theta), stretchX * Math.cos(theta));
    };

    return {
      pixelWidth,
      pixelHeight,
      resolution,
      originX,
      originY,
      originYaw,
      rotationDeg,
      rotationRad,
      stretchX,
      baseViewWidth,
      xMin,
      xMax,
      yMin,
      yMax,
      viewWidth,
      viewHeight,
      toViewPixel,
      presentationToViewPixel,
      toViewHeadingRad,
    };
  }, [
    autoAlign,
    hasPresentation,
    map,
    metadata,
    naturalSize,
    presDoc,
    presSource,
    presentationFeatures,
    validPlannedPath,
    validRobotPose,
    viewportSize,
    visibleEndpoints,
    visibleZones,
  ]);

  const toggleMapTheme = () => {
    setMapTheme((prev) => (prev === 'clinical_light' ? 'clinical_dark' : 'clinical_light'));
  };

  const viewWidth = geometry.viewWidth;
  const viewHeight = geometry.viewHeight;
  const aspectRatio = viewWidth / viewHeight;

  const fittedBox = useMemo(() => {
    if (!viewportSize || viewportSize.width <= 8 || viewportSize.height <= 8) {
      return null;
    }
    const availW = viewportSize.width - 8;
    const availH = viewportSize.height - 8;
    const containerAspect = availW / availH;
    if (containerAspect > aspectRatio) {
      const h = availH;
      return { width: h * aspectRatio, height: h };
    }
    const w = availW;
    return { width: w, height: w / aspectRatio };
  }, [aspectRatio, viewportSize]);

  const scaleBar = useMemo(() => {
    if (!fittedBox) return null;
    return computeMapScaleBar({
      resolutionMPerPixel: geometry.resolution,
      viewWidth: geometry.baseViewWidth,
      canvasWidthPx: fittedBox.width,
      maxWidthPx: 76,
    });
  }, [fittedBox, geometry.baseViewWidth, geometry.resolution]);

  const imageWidthPct = (geometry.pixelWidth / viewWidth) * 100;
  const imageHeightPct = (geometry.pixelHeight / viewHeight) * 100;
  const imageLeftPct = ((-geometry.xMin - geometry.pixelWidth / 2) / viewWidth) * 100;
  const imageTopPct = ((-geometry.yMin - geometry.pixelHeight / 2) / viewHeight) * 100;

  const gridStepPx = Math.max(12, 1 / geometry.resolution);
  const mapBgColor = isDark ? '#0F172A' : hasPresentation ? '#EEF3F8' : '#E2E8F0';
  const hudPillBg = isDark ? 'rgba(15, 23, 42, 0.90)' : 'rgba(255, 255, 255, 0.94)';
  const hudPillBorder = isDark ? 'rgba(148, 163, 184, 0.28)' : '#CBD5E1';
  const hudTextColor = isDark ? '#F8FAFC' : '#0F172A';
  const hudSubTextColor = isDark ? '#94A3B8' : '#475569';

  return (
    <View style={[styles.outerWrapper, { backgroundColor: mapBgColor }]}>
      {/* Thanh tiêu đề bản đồ đặt riêng phía trên để giải phóng 100% khung bản đồ */}
      {showMapChrome && (
        <View
          style={[
            styles.mapTopBar,
            {
              backgroundColor: isDark ? '#0B1220' : '#FFFFFF',
              borderBottomColor: isDark ? '#1E293B' : '#E2E8F0',
            },
          ]}
        >
          <View style={styles.mapTopLeft}>
            {robotBatteryPercent !== undefined ? (
              <>
                <RobotBatteryBadge
                  percent={robotBatteryPercent}
                  theme={isDark ? 'dark' : 'light'}
                  compact
                  testID="map-robot-battery-badge"
                />
                <View style={styles.hudDivider} />
              </>
            ) : null}
            <Ionicons name="map-outline" size={14} color={isDark ? '#38BDF8' : '#0284C7'} />
            <Text style={[styles.hudFloorName, { color: hudTextColor }]} numberOfLines={1}>
              {map.mapName || 'Bản đồ tầng'}
            </Text>
            <View style={styles.hudDivider} />
            <View
              style={[
                styles.hudLiveDot,
                { backgroundColor: isPoseLive ? '#10B981' : '#F59E0B' },
              ]}
            />
            <Text style={[styles.hudStatusText, { color: hudSubTextColor }]}>
              {isPoseLive ? 'Trực tiếp' : 'Chờ vị trí'}
            </Text>
          </View>

          <View style={styles.hudRightCluster}>
            {scaleBar && (
              <View
                style={[
                  styles.topScalePill,
                  { backgroundColor: hudPillBg, borderColor: hudPillBorder },
                ]}
              >
                <Text style={[styles.topScaleText, { color: hudTextColor }]}>
                  {scaleBar.label}
                </Text>
                <View
                  style={[
                    styles.scaleBracket,
                    { width: Math.min(48, Math.max(26, scaleBar.widthPx * 0.72)), borderColor: hudTextColor },
                  ]}
                />
              </View>
            )}

            <TouchableOpacity
              onPress={toggleMapTheme}
              accessibilityRole="button"
              accessibilityLabel="Đổi giao diện bản đồ sáng tối"
              activeOpacity={0.8}
              style={[
                styles.hudThemeButton,
                { backgroundColor: hudPillBg, borderColor: hudPillBorder },
              ]}
            >
              <Ionicons
                name={isDark ? 'sunny' : 'moon'}
                size={12}
                color={isDark ? '#FBBF24' : '#0F172A'}
              />
              <Text style={[styles.hudThemeLabel, { color: hudTextColor }]}>
                {isDark ? 'Sáng' : 'Tối'}
              </Text>
            </TouchableOpacity>

            <View
              style={[
                styles.hudCompassPill,
                { backgroundColor: hudPillBg, borderColor: hudPillBorder },
              ]}
            >
              <Ionicons name="compass-outline" size={12} color={isDark ? '#38BDF8' : '#0284C7'} />
              <Text style={[styles.hudCompassText, { color: hudTextColor }]}>N</Text>
            </View>
          </View>
        </View>
      )}

      {/* Banner chỉ dẫn điều hướng đặt gọn phía trên bản đồ để không che khuất phòng/tường */}
      {guidance && guidance.state !== 'IDLE' && (
        <NavigationGuidanceBanner
          guidance={guidance}
          onStop={interactive ? onStopEscort : undefined}
          isStopping={isStoppingEscort}
        />
      )}

      <View
        style={styles.canvasViewport}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          if (width > 0 && height > 0) {
            setViewportSize((prev) =>
              prev && Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
                ? prev
                : { width, height }
            );
          }
        }}
      >
        <View
          style={styles.canvasCenterLayer}
          pointerEvents={interactive ? 'auto' : 'none'}
        >
          {fittedBox && (
            <View
              style={[
                styles.canvasContainer,
                { width: fittedBox.width, height: fittedBox.height, backgroundColor: mapBgColor },
              ]}
            >
              {!hasPresentation && (
                <View
                  style={[
                    styles.gridBackground,
                    { backgroundColor: isDark ? '#1E293B' : '#CBD5E1' },
                  ]}
                />
              )}

              {!hasPresentation && !skipImageFetch && !imageFailed && mapImageSource && (
                <Image
                  source={mapImageSource}
                  resizeMode="stretch"
                  style={[
                    styles.rotatedMapImage,
                    {
                      width: `${imageWidthPct}%`,
                      height: `${imageHeightPct}%`,
                      left: `${imageLeftPct}%`,
                      top: `${imageTopPct}%`,
                      opacity: isDark ? 0.85 : 1,
                      transform: [{ rotate: `${geometry.rotationDeg}deg` }],
                    },
                  ]}
                  onLoad={(event) => {
                    const src = event.nativeEvent?.source;
                    if (src?.width && src?.height) {
                      setNaturalSize((prev) => prev || { width: src.width, height: src.height });
                    }
                    setIsLoadingImage(false);
                  }}
                  onLoadEnd={() => setIsLoadingImage(false)}
                  onError={() => {
                    setImageFailed(true);
                    setIsLoadingImage(false);
                  }}
                />
              )}

              {!hasPresentation && (
                <View
                  pointerEvents="none"
                  style={[
                    styles.fullSize,
                    isDark ? styles.ottoDarkTint : styles.ottoCadTint,
                  ]}
                />
              )}

              <Svg
                width="100%"
                height="100%"
                viewBox={`0 0 ${viewWidth} ${viewHeight}`}
                preserveAspectRatio="xMidYMid meet"
                style={styles.fullSize}
              >
                <Defs>
                  <Pattern
                    id="clinicalGridPattern"
                    width={gridStepPx}
                    height={gridStepPx}
                    patternUnits="userSpaceOnUse"
                  >
                    <Line
                      x1="0"
                      y1="0"
                      x2={gridStepPx}
                      y2="0"
                      stroke={
                        isDark
                          ? 'rgba(148, 163, 184, 0.14)'
                          : 'rgba(148, 163, 184, 0.24)'
                      }
                      strokeWidth="0.4"
                    />
                    <Line
                      x1="0"
                      y1="0"
                      x2="0"
                      y2={gridStepPx}
                      stroke={
                        isDark
                          ? 'rgba(148, 163, 184, 0.14)'
                          : 'rgba(148, 163, 184, 0.24)'
                      }
                      strokeWidth="0.4"
                    />
                  </Pattern>

                  <LinearGradient id="robotLidarCone" x1="0%" y1="50%" x2="100%" y2="50%">
                    <Stop
                      offset="0%"
                      stopColor={isPoseLive ? '#22D3EE' : '#94A3B8'}
                      stopOpacity={isPoseLive ? '0.38' : '0.18'}
                    />
                    <Stop
                      offset="100%"
                      stopColor={isPoseLive ? '#22D3EE' : '#94A3B8'}
                      stopOpacity="0"
                    />
                  </LinearGradient>

                  <Pattern
                    id="ottoHazardStripe"
                    width="6"
                    height="6"
                    patternUnits="userSpaceOnUse"
                    patternTransform="rotate(45)"
                  >
                    <Rect width="6" height="6" fill="rgba(239, 68, 68, 0.18)" />
                    <Line
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="6"
                      stroke="rgba(220, 38, 38, 0.52)"
                      strokeWidth="2.2"
                    />
                  </Pattern>

                  <Pattern
                    id="ottoSpeedPattern"
                    width="5"
                    height="5"
                    patternUnits="userSpaceOnUse"
                    patternTransform="rotate(-30)"
                  >
                    <Rect width="5" height="5" fill="rgba(14, 165, 233, 0.18)" />
                    <Line
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="5"
                      stroke="rgba(2, 132, 199, 0.36)"
                      strokeWidth="1.4"
                    />
                  </Pattern>
                </Defs>

                {/* Lưới kiến trúc y tế chống chói */}
                <Rect
                  x="0"
                  y="0"
                  width={viewWidth}
                  height={viewHeight}
                  fill="url(#clinicalGridPattern)"
                />

                {/* Sơ đồ vector chuẩn kiến trúc bệnh viện từ GET /maps/{mapId}/presentation/published */}
                {hasPresentation &&
                  presentationFeatures
                    .slice()
                    .sort((a, b) => {
                      const order: Record<string, number> = {
                        CORRIDOR: 0,
                        ROOM: 1,
                        WALL: 2,
                        DOOR: 3,
                        LANDMARK: 4,
                        LABEL: 5,
                      };
                      return (order[a.type] ?? 9) - (order[b.type] ?? 9);
                    })
                    .map((feature, idx) => {
                      const pixelPoints = feature.points.map(geometry.presentationToViewPixel);
                      if (pixelPoints.length === 0) return null;
                      const pointsStr = pixelPoints.map((p) => `${p.x},${p.y}`).join(' ');
                      const strokePx = Math.max(
                        1.2,
                        (Number(feature.lineWidthM) || 0.04) / geometry.resolution
                      );
                      const fontPx = Math.max(
                        4.8,
                        Math.min(11, (Number(feature.fontSizeM) || 0.12) / geometry.resolution)
                      );
                      const featureColor = feature.color || '#334155';

                      if (feature.type === 'ROOM' || feature.type === 'CORRIDOR') {
                        const matchEp =
                          feature.type === 'ROOM'
                            ? visibleEndpoints.find((e) => {
                                if (feature.endpointId && e.endpointId === feature.endpointId) {
                                  return true;
                                }
                                const epCode = (e.endpointCode || '').trim().toLowerCase();
                                const rCode = (feature.roomCode || '').trim().toLowerCase();
                                const rLabel = (feature.label || feature.roomName || '')
                                  .trim()
                                  .toLowerCase();
                                if (rCode && epCode === rCode) return true;
                                if (rLabel && epCode === rLabel) return true;
                                if (
                                  rLabel &&
                                  (e.endpointName || '').toLowerCase().includes(rLabel)
                                ) {
                                  return true;
                                }
                                return false;
                              })
                            : undefined;

                        const displayLabel = formatRoomDisplayLabel(feature);
                        const roomKeys = [
                          feature.id,
                          feature.roomCode,
                          feature.endpointId,
                          displayLabel,
                          feature.roomName,
                        ]
                          .filter((k): k is string => Boolean(k && k.trim()))
                          .map((k) => k.trim().toLowerCase());

                        const selectedKeyNorm = selectedEndpointId
                          ? selectedEndpointId.trim().toLowerCase()
                          : null;
                        const highlightedKeyNorm = highlightedRoomKey
                          ? highlightedRoomKey.trim().toLowerCase()
                          : null;

                        const isSelected = Boolean(
                          (selectedKeyNorm &&
                            (roomKeys.includes(selectedKeyNorm) ||
                              (matchEp &&
                                (matchEp.endpointId?.toLowerCase() === selectedKeyNorm ||
                                  (matchEp.endpointCode || '').toLowerCase() === selectedKeyNorm)))) ||
                            (highlightedKeyNorm && roomKeys.includes(highlightedKeyNorm))
                        );

                        const roomVisual = resolveClinicalRoomStyle({
                          roomType: feature.roomType,
                          rawColor: feature.color,
                          roomCode: feature.roomCode,
                          isSelected,
                          isDark,
                        });

                        const labelBox = computePolygonLabelBox(pixelPoints);
                        const labelLayout = displayLabel
                          ? layoutRoomLabelInBox({
                              label: displayLabel,
                              boxWidth: labelBox.width,
                              boxHeight: labelBox.height,
                              maxFontPx: Math.min(6.4, fontPx * 1.15),
                            })
                          : null;

                        const fillColor =
                          feature.type === 'CORRIDOR'
                            ? isDark
                              ? '#1E293B'
                              : '#FFFFFF'
                            : isSelected
                            ? roomVisual.selectedFill
                            : roomVisual.fill;

                        const strokeColor =
                          feature.type === 'CORRIDOR'
                            ? isDark
                              ? 'rgba(148, 163, 184, 0.25)'
                              : 'rgba(148, 163, 184, 0.45)'
                            : isSelected
                            ? roomVisual.selectedStroke
                            : roomVisual.stroke;

                        return (
                          <G
                            key={feature.id || `pres-room-${idx}`}
                            onPress={
                              interactive && matchEp && onSelectEndpoint
                                ? () => onSelectEndpoint(matchEp)
                                : undefined
                            }
                          >
                            {pixelPoints.length >= 3 ? (
                              <>
                                {isSelected && (
                                  <Polygon
                                    points={pointsStr}
                                    fill="none"
                                    stroke={isDark ? 'rgba(56, 189, 248, 0.36)' : 'rgba(37, 99, 235, 0.28)'}
                                    strokeWidth={Math.max(3.8, strokePx * 1.85)}
                                    strokeLinejoin="round"
                                  />
                                )}
                                <Polygon
                                  points={pointsStr}
                                  fill={fillColor}
                                  stroke={strokeColor}
                                  strokeWidth={
                                    isSelected
                                      ? Math.max(2.1, strokePx * 1.1)
                                      : Math.max(0.85, strokePx * 0.65)
                                  }
                                  strokeLinejoin="round"
                                />
                              </>
                            ) : (
                              <Polyline
                                points={pointsStr}
                                fill="none"
                                stroke={strokeColor}
                                strokeWidth={strokePx}
                                strokeLinecap="round"
                              />
                            )}
                            {feature.type === 'ROOM' && labelLayout ? (
                              <G pointerEvents="none">
                                <Rect
                                  x={labelBox.cx - labelLayout.badgeWidth / 2}
                                  y={labelBox.cy - labelLayout.badgeHeight / 2}
                                  width={labelLayout.badgeWidth}
                                  height={labelLayout.badgeHeight}
                                  rx={Math.min(labelLayout.badgeHeight * 0.38, labelLayout.fontPx * 1.1)}
                                  ry={Math.min(labelLayout.badgeHeight * 0.38, labelLayout.fontPx * 1.1)}
                                  fill={
                                    isSelected
                                      ? isDark
                                        ? '#0284C7'
                                        : '#1D4ED8'
                                      : isDark
                                      ? 'rgba(15, 23, 42, 0.90)'
                                      : 'rgba(255, 255, 255, 0.95)'
                                  }
                                  stroke={
                                    isSelected
                                      ? isDark
                                        ? '#67E8F9'
                                        : '#BFDBFE'
                                      : roomVisual.dotColor
                                  }
                                  strokeWidth={Math.max(0.55, labelLayout.fontPx * 0.14)}
                                />
                                {labelLayout.lines.map((lineText, lineIdx) => {
                                  const totalLines = labelLayout.lines.length;
                                  const firstLineOffset =
                                    -((totalLines - 1) * labelLayout.lineHeightPx) / 2;
                                  const yPos =
                                    labelBox.cy +
                                    firstLineOffset +
                                    lineIdx * labelLayout.lineHeightPx +
                                    labelLayout.fontPx * 0.34;
                                  return (
                                    <SvgText
                                      key={`lbl-${lineIdx}`}
                                      x={labelBox.cx}
                                      y={yPos}
                                      textAnchor="middle"
                                      fontSize={labelLayout.fontPx}
                                      fontWeight="700"
                                      fill={
                                        isSelected
                                          ? '#FFFFFF'
                                          : isDark
                                          ? '#F8FAFC'
                                          : '#0F172A'
                                      }
                                    >
                                      {lineText}
                                    </SvgText>
                                  );
                                })}
                              </G>
                            ) : null}
                          </G>
                        );
                      }

                      if (feature.type === 'WALL' || feature.type === 'DOOR') {
                        const wallStroke =
                          feature.type === 'DOOR'
                            ? isDark
                              ? '#38BDF8'
                              : '#0284C7'
                            : isDark
                            ? '#CBD5E1'
                            : featureColor === '#334155'
                            ? '#1E293B'
                            : featureColor;

                        return (
                          <G key={feature.id || `pres-wall-${idx}`}>
                            {feature.type === 'WALL' && !isDark && (
                              <Polyline
                                points={pointsStr}
                                fill="none"
                                stroke="rgba(15, 23, 42, 0.11)"
                                strokeWidth={strokePx * 1.9}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            )}
                            <Polyline
                              points={pointsStr}
                              fill="none"
                              stroke={wallStroke}
                              strokeWidth={feature.type === 'DOOR' ? strokePx * 1.25 : strokePx}
                              strokeDasharray={feature.type === 'DOOR' ? '3,2' : undefined}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </G>
                        );
                      }

                      const pt0 = pixelPoints[0];
                      if (!pt0) return null;
                      const pointLabel = feature.label || feature.endpointName || '';
                      return (
                        <G key={feature.id || `pres-pt-${idx}`}>
                          {feature.type === 'LANDMARK' && (
                            <Circle
                              cx={pt0.x}
                              cy={pt0.y}
                              r={2.8}
                              fill={isDark ? '#38BDF8' : featureColor}
                              stroke={isDark ? '#0F172A' : '#FFFFFF'}
                              strokeWidth={0.8}
                            />
                          )}
                          {pointLabel ? (
                            <SvgText
                              x={pt0.x}
                              y={pt0.y - 4}
                              fontSize={fontPx}
                              fontWeight="600"
                              fill={isDark ? '#E2E8F0' : featureColor}
                              textAnchor="middle"
                            >
                              {pointLabel}
                            </SvgText>
                          ) : null}
                        </G>
                      );
                    })}

                {/* 0.8. Điểm mốc bản đồ trên bản đồ ảnh SLAM thô (khi chưa có presentation) */}
                {!hasPresentation &&
                  visibleEndpoints.map((ep, idx) => {
                    const p = geometry.toViewPixel({ x: Number(ep.xM), y: Number(ep.yM) });
                    const epR = Math.max(2.2, viewWidth / 76);
                    const isEpSelected = Boolean(
                      selectedEndpointId &&
                        (selectedEndpointId === ep.endpointId ||
                          selectedEndpointId.toLowerCase() === (ep.endpointCode || '').toLowerCase())
                    );
                    const epLabel = (ep.endpointName || ep.endpointCode || '').trim();
                    const epFont = Math.max(3.6, viewWidth / 46);
                    return (
                      <G
                        key={ep.endpointId || ep.endpointCode || `ep-${idx}`}
                        onPress={
                          interactive && onSelectEndpoint ? () => onSelectEndpoint(ep) : undefined
                        }
                      >
                        <Circle
                          cx={p.x}
                          cy={p.y}
                          r={isEpSelected ? epR * 1.45 : epR}
                          fill={isEpSelected ? '#2563EB' : '#0284C7'}
                          stroke="#FFFFFF"
                          strokeWidth={Math.max(0.8, viewWidth / 150)}
                        />
                        {epLabel ? (
                          <G pointerEvents="none">
                            <SvgText
                              x={p.x}
                              y={p.y - epR - 2.2}
                              fontSize={epFont}
                              fontWeight="700"
                              fill={isDark ? '#0F172A' : '#FFFFFF'}
                              stroke={isDark ? '#0F172A' : '#FFFFFF'}
                              strokeWidth={Math.max(1.6, viewWidth / 100)}
                              strokeLinejoin="round"
                              textAnchor="middle"
                            >
                              {epLabel}
                            </SvgText>
                            <SvgText
                              x={p.x}
                              y={p.y - epR - 2.2}
                              fontSize={epFont}
                              fontWeight="700"
                              fill={isDark ? '#F8FAFC' : '#0F172A'}
                              textAnchor="middle"
                            >
                              {epLabel}
                            </SvgText>
                          </G>
                        ) : null}
                      </G>
                    );
                  })}

                {/* 1. Các phân khu Traffic Control (Zones) */}
                {visibleZones.map(({ zone, points }) => {
                  const pixelPoints = points.map(geometry.toViewPixel);
                  const pointsText = pixelPoints.map((point) => `${point.x},${point.y}`).join(' ');
                  const firstPt = pixelPoints[0];
                  const zoneEndpoint = visibleEndpoints.find(
                    (endpoint) => endpoint.zoneId === zone.zoneId
                  );
                  const isKeepOut = zone.zoneType === 'KEEP_OUT';
                  const fillStyle = isKeepOut ? 'url(#ottoHazardStripe)' : 'url(#ottoSpeedPattern)';
                  const strokeColor = isKeepOut ? '#EF4444' : '#0284C7';
                  const speedVal = zone.speedLimitMps ?? (zone as any).maxLinearSpeedMps;
                  const speedSuffix =
                    zone.zoneType === 'SPEED' && speedVal ? ` (${speedVal} m/s)` : '';
                  const zoneLabel = `${(zone.zoneName || zone.zoneCode || '').trim()}${speedSuffix}`;
                  const zoneFontSize = Math.max(3.6, viewWidth / 44);

                  return (
                    <G
                      key={zone.zoneId || zone.zoneCode}
                      onPress={
                        interactive && zoneEndpoint && onSelectEndpoint
                          ? () => onSelectEndpoint(zoneEndpoint)
                          : undefined
                      }
                    >
                      <Polygon
                        points={pointsText}
                        fill={fillStyle}
                        stroke={strokeColor}
                        strokeWidth={Math.max(0.9, viewWidth / 160)}
                        strokeLinejoin="round"
                      />
                      {firstPt && zoneLabel ? (
                        <G pointerEvents="none">
                          <SvgText
                            x={firstPt.x + 2}
                            y={firstPt.y - 2}
                            fontSize={zoneFontSize}
                            fontWeight="700"
                            fill={isDark ? '#0F172A' : '#FFFFFF'}
                            stroke={isDark ? '#0F172A' : '#FFFFFF'}
                            strokeWidth={Math.max(1.6, viewWidth / 110)}
                            strokeLinejoin="round"
                          >
                            {zoneLabel}
                          </SvgText>
                          <SvgText
                            x={firstPt.x + 2}
                            y={firstPt.y - 2}
                            fontSize={zoneFontSize}
                            fontWeight="700"
                            fill={isDark ? '#F8FAFC' : '#1F2430'}
                          >
                            {zoneLabel}
                          </SvgText>
                        </G>
                      ) : null}
                    </G>
                  );
                })}

                {/* 2. Đường dẫn Nav2 (Hào quang + Casing trắng + Đường chính #2563EB + Mũi dẫn hướng + Ghim đích) */}
                {validPlannedPath && (() => {
                  const isTracking =
                    guidance?.state === 'TRACKING' &&
                    guidance.projection &&
                    typeof guidance.segmentIndex === 'number';

                  // Đoạn sắp đi (upcoming path)
                  const upcomingPoints: MapPlanPoint[] = isTracking
                    ? [
                        { xM: guidance.projection!.xM, yM: guidance.projection!.yM },
                        ...validPlannedPath.slice(guidance.segmentIndex! + 1),
                      ]
                    : validPlannedPath;

                  // Đoạn đã đi qua (completed path)
                  const completedPoints: MapPlanPoint[] = isTracking
                    ? [
                        ...validPlannedPath.slice(0, guidance.segmentIndex! + 1),
                        { xM: guidance.projection!.xM, yM: guidance.projection!.yM },
                      ]
                    : [];

                  const completedPoly =
                    completedPoints.length >= 2
                      ? completedPoints
                          .map((pt) => {
                            const p = geometry.toViewPixel({ x: Number(pt.xM), y: Number(pt.yM) });
                            return `${p.x},${p.y}`;
                          })
                          .join(' ')
                      : '';

                  const upcomingPoly = upcomingPoints
                    .map((pt) => {
                      const p = geometry.toViewPixel({ x: Number(pt.xM), y: Number(pt.yM) });
                      return `${p.x},${p.y}`;
                    })
                    .join(' ');

                  const lastPt = validPlannedPath[validPlannedPath.length - 1];
                  const endPixel = lastPt ? geometry.toViewPixel({ x: lastPt.xM, y: lastPt.yM }) : null;

                  const destEndpoint = lastPt
                    ? visibleEndpoints.find(
                        (ep) =>
                          Math.hypot(Number(ep.xM) - lastPt.xM, Number(ep.yM) - lastPt.yM) <= 0.12
                      )
                    : undefined;
                  const destLabel = (
                    destEndpoint?.endpointName ||
                    destEndpoint?.endpointCode ||
                    ''
                  ).trim();
                  const destFontSize = Math.max(4.0, viewWidth / 42);
                  const destPinRadius = Math.max(3.2, viewWidth / 46);
                  const destBadgePadX = destFontSize * 0.7;
                  const destBadgeW = Math.max(
                    destFontSize * 4.5,
                    destLabel.length * destFontSize * 0.56 + destBadgePadX * 2
                  );
                  const destBadgeH = destFontSize * 1.72;

                  // Điểm rẽ tiếp theo (turn indicator badge trên bản đồ)
                  const turnPixel =
                    guidance?.state === 'TRACKING' &&
                    guidance.turn &&
                    guidance.direction !== 'STRAIGHT'
                      ? geometry.toViewPixel({ x: guidance.turn.xM, y: guidance.turn.yM })
                      : null;
                  const turnBadgeRadius = Math.max(4.8, viewWidth / 30);

                  return (
                    <G>
                      {/* 2a. Đoạn đường đã đi qua (casing mờ + nét trầm) */}
                      {completedPoints.length >= 2 && completedPoly && (
                        <>
                          <Polyline
                            points={completedPoly}
                            fill="none"
                            stroke={isDark ? '#0F172A' : '#FFFFFF'}
                            strokeWidth={Math.max(4.0, viewWidth / 34)}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                          <Polyline
                            points={completedPoly}
                            fill="none"
                            stroke={isDark ? '#475569' : '#A8BDD6'}
                            strokeWidth={Math.max(2.3, viewWidth / 54)}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </>
                      )}

                      {/* 2b. Đoạn sắp đi: Hào quang + Viền casing + Nét chính xanh dương + Vạch định hướng */}
                      <Polyline
                        points={upcomingPoly}
                        fill="none"
                        stroke={isDark ? 'rgba(56, 189, 248, 0.28)' : 'rgba(37, 99, 235, 0.20)'}
                        strokeWidth={Math.max(6.2, viewWidth / 22)}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <Polyline
                        points={upcomingPoly}
                        fill="none"
                        stroke={isDark ? '#0F172A' : '#FFFFFF'}
                        strokeWidth={Math.max(4.4, viewWidth / 30)}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <Polyline
                        points={upcomingPoly}
                        fill="none"
                        stroke={isDark ? '#38BDF8' : '#2563EB'}
                        strokeWidth={Math.max(2.7, viewWidth / 46)}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <Polyline
                        points={upcomingPoly}
                        fill="none"
                        stroke="#DBEAFE"
                        strokeWidth={Math.max(1.0, viewWidth / 115)}
                        strokeDasharray={`${Math.max(2.2, viewWidth / 65)},${Math.max(4.2, viewWidth / 36)}`}
                        strokeLinecap="round"
                      />

                      {/* 2c. Điểm ghim đích nổi bật (Destination Beacon + Pill Label) */}
                      {endPixel && (
                        <G>
                          <Circle
                            cx={endPixel.x}
                            cy={endPixel.y}
                            r={destPinRadius * 1.9}
                            fill="rgba(220, 38, 38, 0.20)"
                          />
                          <Circle
                            cx={endPixel.x}
                            cy={endPixel.y}
                            r={destPinRadius}
                            fill="#DC2626"
                            stroke="#FFFFFF"
                            strokeWidth={Math.max(1.3, viewWidth / 110)}
                          />
                          <Circle
                            cx={endPixel.x}
                            cy={endPixel.y}
                            r={destPinRadius * 0.36}
                            fill="#FFFFFF"
                          />
                          {destLabel ? (
                            <G pointerEvents="none">
                              <Rect
                                x={endPixel.x - destBadgeW / 2}
                                y={endPixel.y - destPinRadius - destBadgeH - 2.5}
                                width={destBadgeW}
                                height={destBadgeH}
                                rx={destBadgeH / 2}
                                ry={destBadgeH / 2}
                                fill="#DC2626"
                                stroke="#FFFFFF"
                                strokeWidth={Math.max(0.8, viewWidth / 160)}
                              />
                              <SvgText
                                x={endPixel.x}
                                y={endPixel.y - destPinRadius - destBadgeH * 0.28 - 2.5}
                                textAnchor="middle"
                                fontSize={destFontSize}
                                fontWeight="800"
                                fill="#FFFFFF"
                              >
                                {destLabel}
                              </SvgText>
                            </G>
                          ) : null}
                        </G>
                      )}

                      {/* 2d. Dấu rẽ ở ngã rẽ tiếp theo (Turn Badge) */}
                      {turnPixel && (
                        <G>
                          <Circle
                            cx={turnPixel.x}
                            cy={turnPixel.y}
                            r={turnBadgeRadius * 1.35}
                            fill="rgba(14, 165, 233, 0.24)"
                          />
                          <Circle
                            cx={turnPixel.x}
                            cy={turnPixel.y}
                            r={turnBadgeRadius}
                            fill="#0369A1"
                            stroke="#FFFFFF"
                            strokeWidth={Math.max(1.3, viewWidth / 110)}
                          />
                          <SvgText
                            x={turnPixel.x}
                            y={turnPixel.y + turnBadgeRadius * 0.38}
                            fill="#FFFFFF"
                            fontSize={turnBadgeRadius * 1.25}
                            fontWeight="900"
                            textAnchor="middle"
                          >
                            {guidanceSymbol(guidance?.direction)}
                          </SvgText>
                        </G>
                      )}
                    </G>
                  );
                })()}

                {/* 3. Vị trí và Hướng của Robot AMR phong cách OTTO Motors */}
                {markerRobotPose && (() => {
                  const robotPt = geometry.toViewPixel({
                    x: markerRobotPose.xM,
                    y: markerRobotPose.yM,
                  });
                  const angleDeg = (geometry.toViewHeadingRad(markerRobotPose.yawRad) * 180) / Math.PI;
                  const s = Math.max(5.5, viewWidth / 28);
                  const bodyL = s * 2.15;
                  const bodyW = s * 1.48;
                  const cornerR = bodyW * 0.28;
                  const ledColor = isPoseLive ? '#06B6D4' : '#94A3B8';
                  const ledBright = isPoseLive ? '#22D3EE' : '#CBD5E1';
                  const auraFill = isPoseLive ? 'rgba(6, 182, 212, 0.14)' : 'rgba(148, 163, 184, 0.12)';
                  const auraStroke = isPoseLive
                    ? 'rgba(6, 182, 212, 0.45)'
                    : 'rgba(148, 163, 184, 0.28)';
                  const sideStripH = Math.max(0.8, s * 0.11);

                  return (
                    <G
                      pointerEvents="none"
                      testID="robot-position-marker"
                      transform={`translate(${robotPt.x}, ${robotPt.y}) rotate(${angleDeg})`}
                    >
                      {/* Vòng hào quang telemetry xung quanh robot */}
                      <Circle
                        cx={0}
                        cy={0}
                        r={bodyL * 0.92}
                        fill={auraFill}
                        stroke={auraStroke}
                        strokeWidth={Math.max(0.6, s * 0.08)}
                      />
                      {/* Vùng quét cảm biến LiDAR mượt gradient phía trước (+x) */}
                      <Polygon
                        points={`${bodyL * 0.42},0 ${bodyL * 1.28},${-bodyW * 0.72} ${bodyL * 1.28},${bodyW * 0.72}`}
                        fill="url(#robotLidarCone)"
                      />
                      {/* Bóng đổ khung xe AMR */}
                      <Rect
                        x={-bodyL / 2 + s * 0.06}
                        y={-bodyW / 2 + s * 0.1}
                        width={bodyL}
                        height={bodyW}
                        rx={cornerR}
                        ry={cornerR}
                        fill="rgba(15, 23, 42, 0.24)"
                      />
                      {/* Thân xe OTTO trắng bo góc */}
                      <Rect
                        x={-bodyL / 2}
                        y={-bodyW / 2}
                        width={bodyL}
                        height={bodyW}
                        rx={cornerR}
                        ry={cornerR}
                        fill="#FFFFFF"
                        stroke="#0F172A"
                        strokeWidth={Math.max(0.95, s * 0.12)}
                      />
                      {/* Dải LED Cyan mặt trước (mũi xe +x) */}
                      <Rect
                        x={bodyL * 0.31}
                        y={-bodyW * 0.43}
                        width={bodyL * 0.17}
                        height={bodyW * 0.86}
                        rx={cornerR * 0.45}
                        ry={cornerR * 0.45}
                        fill={ledColor}
                      />
                      <Rect
                        x={bodyL * 0.36}
                        y={-bodyW * 0.33}
                        width={bodyL * 0.09}
                        height={bodyW * 0.66}
                        rx={cornerR * 0.3}
                        ry={cornerR * 0.3}
                        fill={ledBright}
                      />
                      {/* Dải LED sườn xe 2 bên */}
                      <Rect
                        x={-bodyL * 0.24}
                        y={-bodyW * 0.48}
                        width={bodyL * 0.44}
                        height={sideStripH}
                        rx={sideStripH / 2}
                        fill={ledColor}
                      />
                      <Rect
                        x={-bodyL * 0.24}
                        y={bodyW * 0.48 - sideStripH}
                        width={bodyL * 0.44}
                        height={sideStripH}
                        rx={sideStripH / 2}
                        fill={ledColor}
                      />
                      {/* Nắp khoang màu tối ở giữa thân */}
                      <Rect
                        x={-bodyL * 0.34}
                        y={-bodyW * 0.32}
                        width={bodyL * 0.56}
                        height={bodyW * 0.64}
                        rx={cornerR * 0.45}
                        ry={cornerR * 0.45}
                        fill="#1E293B"
                        stroke="#334155"
                        strokeWidth={Math.max(0.5, s * 0.06)}
                      />
                      {/* Mũi tên định hướng tiến phía trước trên nắp khoang */}
                      <Polygon
                        points={`${bodyL * 0.12},0 ${-bodyL * 0.06},${-bodyW * 0.17} ${-bodyL * 0.01},0 ${-bodyL * 0.06},${bodyW * 0.17}`}
                        fill={ledBright}
                      />
                      {/* Cụm LiDAR đầu xe */}
                      <Circle
                        cx={bodyL * 0.22}
                        cy={0}
                        r={Math.max(1.0, s * 0.14)}
                        fill="#0F172A"
                        stroke={ledBright}
                        strokeWidth={Math.max(0.55, s * 0.07)}
                      />
                      {/* Đèn đuôi phân biệt mặt sau (-x) */}
                      <Rect
                        x={-bodyL * 0.46}
                        y={-bodyW * 0.24}
                        width={Math.max(0.8, s * 0.09)}
                        height={bodyW * 0.48}
                        rx={0.4}
                        fill="#64748B"
                      />
                    </G>
                  );
                })()}
              </Svg>

              {!hasPresentation && isLoadingImage && !naturalSize && !autoAlign && !imageFailed && (
                <View style={styles.loadingOverlay} pointerEvents="none">
                  <ActivityIndicator size="small" color="#2563EB" />
                  <Text style={styles.loadingText}>Đang tải & căn chỉnh bản đồ SLAM...</Text>
                </View>
              )}

              {!hasPresentation && imageFailed && (
                <View style={styles.warningBadge} pointerEvents="none">
                  <Text style={styles.warningText}>
                    Đang hiển thị bản đồ từ dữ liệu tọa độ SLAM
                  </Text>
                </View>
              )}
            </View>
          )}
        </View>
      </View>

      {/* Thanh chú thích chuẩn bản đồ chỉ đường y tế */}
      <View
        style={[
          styles.legendBar,
          {
            backgroundColor: isDark ? '#0B1220' : '#FFFFFF',
            borderTopColor: isDark ? '#1E293B' : '#E2E8F0',
          },
        ]}
      >
        <View style={styles.legendRow}>
          <View style={styles.legendLeftGroup}>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: '#06B6D4' }]} />
              <Text style={[styles.legendLabel, { color: hudSubTextColor }]}>Robot AMR</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: '#DC2626' }]} />
              <Text style={[styles.legendLabel, { color: hudSubTextColor }]}>Điểm đến</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: isDark ? '#38BDF8' : '#2563EB' }]} />
              <Text style={[styles.legendLabel, { color: hudSubTextColor }]}>Đường chỉ đường</Text>
            </View>
            {visibleZones.length > 0 && (
              <View style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: '#EF4444' }]} />
                <Text style={[styles.legendLabel, { color: hudSubTextColor }]}>Vùng hạn chế</Text>
              </View>
            )}
          </View>

          {markerRobotPose && (
            <Text style={[styles.legendCoordsText, { color: hudSubTextColor }]}>
              X {markerRobotPose.xM.toFixed(2)}m · Y {markerRobotPose.yM.toFixed(2)}m
            </Text>
          )}
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  outerWrapper: {
    flex: 1,
    width: '100%',
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    overflow: 'hidden',
  },
  canvasViewport: {
    flex: 1,
    minHeight: 0,
    width: '100%',
    position: 'relative',
    overflow: 'hidden',
  },
  canvasCenterLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    padding: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  canvasContainer: {
    position: 'relative',
    overflow: 'hidden',
  },
  rotatedMapImage: {
    position: 'absolute',
  },
  fullSize: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    width: '100%',
    height: '100%',
  },
  ottoCadTint: {
    backgroundColor: 'rgba(14, 116, 144, 0.07)',
  },
  ottoDarkTint: {
    backgroundColor: 'rgba(15, 23, 42, 0.24)',
  },
  gridBackground: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#CDCDCD',
  },
  ottoAxisHud: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
  },
  ottoAxisTextCol: {
    justifyContent: 'center',
  },
  ottoAxisCoordText: {
    color: '#E2E8F0',
    fontSize: 8.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  ottoLivePillWrap: {
    position: 'absolute',
    bottom: 6,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  ottoLivePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3.5,
    borderRadius: 999,
    backgroundColor: 'rgba(15, 23, 42, 0.90)',
    borderWidth: 1.2,
    borderColor: '#10B981',
  },
  ottoLiveLockIcon: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#10B981',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ottoLivePillText: {
    color: '#F8FAFC',
    fontSize: 9,
    fontWeight: '700',
  },
  ottoFilterBtn: {
    position: 'absolute',
    top: 6,
    right: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.86)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.35)',
  },
  ottoFilterBtnText: {
    color: '#E0F2FE',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(248, 250, 252, 0.82)',
  },
  loadingText: {
    color: '#334155',
    fontSize: 11,
    fontWeight: '700',
  },
  warningBadge: {
    position: 'absolute',
    left: 6,
    right: 6,
    bottom: 34,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: 'rgba(254, 243, 199, 0.95)',
  },
  warningText: {
    color: '#92400E',
    fontSize: 9.5,
    fontWeight: '700',
    textAlign: 'center',
  },
  legendBar: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  legendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  legendLeftGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  legendLabel: {
    color: '#475569',
    fontSize: 11,
    fontWeight: '600',
  },
  legendCoordsText: {
    fontSize: 10.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  mapTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  mapTopLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  hudFloorName: {
    fontSize: 12.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  hudDivider: {
    width: 1,
    height: 12,
    backgroundColor: 'rgba(148, 163, 184, 0.45)',
  },
  hudLiveDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  hudStatusText: {
    fontSize: 11,
    fontWeight: '600',
  },
  hudRightCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  topScalePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  topScaleText: {
    fontSize: 10.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  hudThemeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  hudThemeLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  hudCompassPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  hudCompassText: {
    fontSize: 10.5,
    fontWeight: '800',
  },
  scaleBracket: {
    height: 4,
    borderLeftWidth: 1.5,
    borderRightWidth: 1.5,
    borderBottomWidth: 1.5,
  },
});
