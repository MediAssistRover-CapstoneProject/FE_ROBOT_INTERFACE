import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-constants', () => ({
  default: {
    expoConfig: {
      hostUri: '127.0.0.1:8081',
    },
  },
}));

import { resolveSosLocationFromRuntime } from '../src/features/emergency/sosPoseValidation';
import { selectBestHospitalMap } from '../src/services/api/robotMapService';
import type { EndpointResponse, MapResponse } from '../src/components/map/BackendHospitalMap';

const ACTIVE_MAP_ID = 'f5448b68-db7c-4240-8215-d3de3c8d2934';
const INACTIVE_MAP_ID = 'bdf6503a-d38e-4bde-9a67-763e91668593';

describe('resolveSosLocationFromRuntime', () => {
  it('accepts valid live pose matching activeMap, robotCurrentMap, sessionMap, and assetHash (including 0,0 coordinates)', () => {
    const res = resolveSosLocationFromRuntime({
      robotPose: {
        mapId: ACTIVE_MAP_ID,
        xM: 0,
        yM: 0,
        yawRad: 0,
        fresh: true,
        capturedAt: '2026-11-20T06:41:00Z',
      },
      isPoseLive: true,
      activeMapId: ACTIVE_MAP_ID,
      robotCurrentMapId: ACTIVE_MAP_ID,
      sessionMapId: ACTIVE_MAP_ID,
      mapAssetHash: 'hash-a',
      sessionMapAssetHash: 'hash-a',
      observedAt: '2026-11-20T06:41:02Z',
    });

    expect(res).toEqual({
      hasValidPose: true,
      mapId: ACTIVE_MAP_ID,
      xM: 0,
      yM: 0,
      reason: 'VALID_LIVE_POSE',
      poseAgeMs: 2000,
    });
  });

  it('rejects stale or offline pose without emitting fake coordinates', () => {
    const offline = resolveSosLocationFromRuntime({
      robotPose: {
        mapId: ACTIVE_MAP_ID,
        xM: 2.1766,
        yM: -0.5733,
        yawRad: 2.43,
        fresh: false,
        capturedAt: '2026-11-20T06:41:02.268194Z',
      },
      isPoseLive: false,
      activeMapId: ACTIVE_MAP_ID,
      robotCurrentMapId: ACTIVE_MAP_ID,
      observedAt: '2026-11-20T06:58:19Z',
    });

    expect(offline.hasValidPose).toBe(false);
    expect(offline.mapId).toBeUndefined();
    expect(offline.xM).toBeUndefined();
    expect(offline.yM).toBeUndefined();
    expect(offline.reason).toBe('POSE_NOT_LIVE');

    const stale = resolveSosLocationFromRuntime({
      robotPose: {
        mapId: ACTIVE_MAP_ID,
        xM: 1.5,
        yM: 0.5,
        yawRad: 0,
        fresh: true,
        capturedAt: '2026-11-20T06:40:00Z',
      },
      isPoseLive: true,
      activeMapId: ACTIVE_MAP_ID,
      observedAt: '2026-11-20T06:40:25Z',
    });

    expect(stale.hasValidPose).toBe(false);
    expect(stale.reason).toBe('POSE_STALE');
    expect(stale.poseAgeMs).toBe(25_000);
    expect(stale.xM).toBeUndefined();
  });

  it('rejects cross-map pose and missing pose.mapId so Map A coordinates are never paired with Map B mapId', () => {
    const mismatchActive = resolveSosLocationFromRuntime({
      robotPose: {
        mapId: INACTIVE_MAP_ID,
        xM: 2.79,
        yM: 1.39,
        yawRad: 0,
        fresh: true,
        capturedAt: '2026-11-20T06:41:00Z',
      },
      isPoseLive: true,
      activeMapId: ACTIVE_MAP_ID,
      robotCurrentMapId: INACTIVE_MAP_ID,
      observedAt: '2026-11-20T06:41:02Z',
    });
    expect(mismatchActive.hasValidPose).toBe(false);
    expect(mismatchActive.reason).toBe('POSE_MAP_MISMATCH_ACTIVE');
    expect(mismatchActive.mapId).toBeUndefined();

    const mismatchRobot = resolveSosLocationFromRuntime({
      robotPose: {
        mapId: INACTIVE_MAP_ID,
        xM: 2.79,
        yM: 1.39,
        yawRad: 0,
        fresh: true,
      },
      isPoseLive: true,
      activeMapId: INACTIVE_MAP_ID,
      robotCurrentMapId: ACTIVE_MAP_ID,
    });
    expect(mismatchRobot.hasValidPose).toBe(false);
    expect(mismatchRobot.reason).toBe('POSE_MAP_MISMATCH_ROBOT');

    const untaggedPose = resolveSosLocationFromRuntime({
      robotPose: {
        xM: 1.0,
        yM: 2.0,
        yawRad: 0,
        fresh: true,
      },
      isPoseLive: true,
      activeMapId: ACTIVE_MAP_ID,
    });
    expect(untaggedPose.hasValidPose).toBe(false);
    expect(untaggedPose.reason).toBe('POSE_MAP_MISSING');

    const assetMismatch = resolveSosLocationFromRuntime({
      robotPose: {
        mapId: ACTIVE_MAP_ID,
        xM: 1.0,
        yM: 2.0,
        yawRad: 0,
        fresh: true,
      },
      isPoseLive: true,
      activeMapId: ACTIVE_MAP_ID,
      robotCurrentMapId: ACTIVE_MAP_ID,
      mapAssetHash: 'hash-old',
      sessionMapAssetHash: 'hash-new',
    });
    expect(assetMismatch.hasValidPose).toBe(false);
    expect(assetMismatch.reason).toBe('MAP_ASSET_HASH_MISMATCH');
  });
});

describe('selectBestHospitalMap & SOS destination decoupling', () => {
  it('selects ACTIVE map and robotCurrentMapId (f5448b68) over INACTIVE map (bdf6503a) even with tied or more endpoints', () => {
    const maps: MapResponse[] = [
      { mapId: INACTIVE_MAP_ID, mapName: 'map mới nhất', status: 'INACTIVE' },
      { mapId: ACTIVE_MAP_ID, mapName: 'final o truong', status: 'ACTIVE' },
    ];
    const endpoints: EndpointResponse[] = [
      ...Array.from({ length: 12 }, (_, idx) => ({
        endpointId: `old-${idx}`,
        mapId: INACTIVE_MAP_ID,
        endpointCode: `OLD_${idx}`,
        xM: 1,
        yM: 1,
        active: true,
      })),
      {
        endpointId: 'new-1',
        mapId: ACTIVE_MAP_ID,
        endpointCode: 'SOS_05',
        xM: -0.18,
        yM: 0.76,
        active: true,
      },
    ];

    const picked = selectBestHospitalMap({
      maps,
      endpoints,
      robotCurrentMapId: ACTIVE_MAP_ID,
    });
    expect(picked.mapId).toBe(ACTIVE_MAP_ID);

    // Even when robotCurrentMapId is omitted, ACTIVE map still beats INACTIVE map with more endpoints
    const pickedActiveOnly = selectBestHospitalMap({ maps, endpoints });
    expect(pickedActiveOnly.mapId).toBe(ACTIVE_MAP_ID);
  });

  it('PatientHubScreen uses resolveSosLocationFromRuntime and never forwards navigation destination as SOS roomCode/roomName', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../src/features/patient/PatientHubScreen.tsx'),
      'utf8',
    );
    const sosHandlerStart = src.indexOf('const handleEmergencySos');
    const sosHandlerEnd = src.indexOf('const handleAuthCompleteOrDismiss');
    expect(sosHandlerStart).toBeGreaterThan(-1);
    expect(sosHandlerEnd).toBeGreaterThan(sosHandlerStart);
    const sosHandlerSrc = src.slice(sosHandlerStart, sosHandlerEnd);
    expect(sosHandlerSrc).toContain('resolveSosLocationFromRuntime');
    expect(sosHandlerSrc).not.toContain('activeDestinationEndpoint');
    expect(sosHandlerSrc).not.toContain('roomCode');
    expect(sosHandlerSrc).not.toContain('destinationName');
  });
});
