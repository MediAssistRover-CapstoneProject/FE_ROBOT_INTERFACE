import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeIsotropicFittedBox,
  computeMapScaleBar,
  computeOrthogonalSnappedRotationDeg,
  createOrthogonalAxisSnapper,
  formatRoomDisplayLabel,
  layoutRoomLabelInBox,
  resolveClinicalRoomStyle,
} from '../src/components/map/mapPalette';

describe('mapPalette clinical hospital wayfinding helpers', () => {
  it('resolves distinct high-contrast light and dark room styles for clinical categories and selection states', () => {
    const examLight = resolveClinicalRoomStyle({
      roomType: 'EXAMINATION',
      roomCode: 'ROOM_03',
      isSelected: false,
      isDark: false,
    });
    const wardLight = resolveClinicalRoomStyle({
      roomType: 'WARD',
      roomCode: 'ROOM_01',
      isSelected: false,
      isDark: false,
    });
    const waitingLight = resolveClinicalRoomStyle({
      roomType: 'WAITING_AREA',
      roomCode: 'ROOM_LT',
      isSelected: false,
      isDark: false,
    });
    const wcLight = resolveClinicalRoomStyle({
      roomType: 'OTHER',
      roomCode: 'ROOM_WC',
      isSelected: false,
      isDark: false,
    });
    const khoDark = resolveClinicalRoomStyle({
      roomType: 'OTHER',
      roomCode: 'ROOM_KHO',
      isSelected: true,
      isDark: true,
    });

    expect(examLight.categoryLabel).toBe('Phòng khám');
    expect(wardLight.categoryLabel).toBe('Phòng bệnh');
    expect(waitingLight.categoryLabel).toBe('Lễ tân & Chờ');
    expect(wcLight.categoryLabel).toBe('Vệ sinh');
    expect(khoDark.categoryLabel).toBe('Kho & Hậu cần');

    expect(examLight.dotColor).not.toBe(wardLight.dotColor);
    expect(examLight.fill).not.toBe(khoDark.fill);
    expect(examLight.selectedStroke).toBe('#1D4ED8');
    expect(khoDark.selectedStroke).toBe('#38BDF8');
  });

  it('formats room display labels cleanly while preserving short uppercase acronyms', () => {
    expect(formatRoomDisplayLabel({ label: 'kho', roomName: 'kho', roomCode: 'ROOM_KHO' })).toBe('Kho');
    expect(formatRoomDisplayLabel({ label: 'WC', roomName: 'WC', roomCode: 'ROOM_WC' })).toBe('WC');
    expect(formatRoomDisplayLabel({ label: 'LT', roomName: 'LT', roomCode: 'ROOM_LT' })).toBe('LT');
    expect(formatRoomDisplayLabel({ label: 'nhà vệ sinh', roomName: 'nhà vệ sinh' })).toBe('Nhà vệ sinh');
    expect(formatRoomDisplayLabel({ label: 'Phòng x quang', roomName: 'Phòng x quang' })).toBe('Phòng X quang');
    expect(formatRoomDisplayLabel({ label: 'Phòng sos', roomName: 'Phòng sos' })).toBe('Phòng SOS');
    expect(formatRoomDisplayLabel({ label: '  Phòng 01  ', roomCode: 'ROOM_01' })).toBe('Phòng 01');
    expect(formatRoomDisplayLabel({ label: '', roomName: null, roomCode: 'ROOM_09' })).toBe('ROOM_09');
    expect(formatRoomDisplayLabel({})).toBe('');
  });

  it('snaps skewed presentation rotation to dominant orthogonal walls and rectifies crooked room corners while keeping diagonal chamfers', () => {
    // Wall tilted at +13.3° in (u, v) space with baseRotationDeg -100.6° (2.7° off horizontal)
    const theta = (13.3 * Math.PI) / 180;
    const res = 0.025;
    const heightPx = 192;
    const p1 = { x: 1.0, y: 4.5 };
    const p2 = {
      x: 1.0 + 3.0 * Math.cos(theta),
      y: 4.5 - 3.0 * Math.sin(theta),
    };
    const p3 = {
      x: p2.x - 2.0 * Math.sin(theta),
      y: p2.y - 2.0 * Math.cos(theta),
    };

    const snappedDeg = computeOrthogonalSnappedRotationDeg({
      features: [
        { type: 'WALL', points: [p1, p2] },
        { type: 'WALL', points: [p2, p3] },
      ],
      resolutionMPerPixel: res,
      heightPx,
      baseRotationDeg: -100.6,
    });
    expect(snappedDeg).toBeCloseTo(-103.3, 1);

    // Rectifies crooked trapezoid corners (-23.0 vs -19.4 and 80.1 vs 75.2) into straight vertical/horizontal edges
    // while leaving a 45° doorway chamfer segment untouched.
    const snapper = createOrthogonalAxisSnapper({
      rotatedPolylines: [
        {
          type: 'ROOM',
          closed: true,
          points: [
            { x: -19.4, y: 69.8 },
            { x: -23.0, y: 42.8 },
            { x: -50.0, y: 43.4 },
            { x: -49.3, y: 71.0 },
          ],
        },
        {
          type: 'ROOM',
          closed: true,
          points: [
            { x: -50.9, y: -43.1 },
            { x: -50.1, y: -70.7 },
            { x: -77.3, y: -70.3 },
            { x: -78.3, y: -27.1 }, // diagonal bottom edge to (-50.9, -43.1) ~ 30°
          ],
        },
        {
          type: 'WALL',
          closed: false,
          points: [
            { x: 80.1, y: -70.1 },
            { x: 75.2, y: 70.7 },
          ],
        },
      ],
      spanX: 158,
      spanY: 141,
    });

    // Vertical wall corners snap to the exact shared X
    expect(snapper.snapX(-19.4)).toBeCloseTo(snapper.snapX(-23.0), 4);
    expect(snapper.snapX(80.1)).toBeCloseTo(snapper.snapX(75.2), 4);
    // Horizontal edges snap to the exact shared Y
    expect(snapper.snapY(69.8)).toBeCloseTo(snapper.snapY(71.0), 4);
    // Diagonal bottom chamfer vertex Y (-27.1) stays separate from -43.1!
    expect(Math.abs(snapper.snapY(-27.1) - snapper.snapY(-43.1))).toBeGreaterThan(10);
  });

  it('splits long Vietnamese room names onto 2 balanced lines sized strictly inside the room box', () => {
    for (const label of [
      'Phòng tiêm chủng',
      'Phòng điều dưỡng',
      'Phòng phụ khoa',
      'Phòng x quang',
      'nhà vệ sinh',
    ]) {
      const boxW = 28;
      const boxH = 28;
      const layout = layoutRoomLabelInBox({
        label,
        boxWidth: boxW,
        boxHeight: boxH,
        maxFontPx: 6.2,
      });

      expect(layout.lines.length).toBe(2);
      expect(layout.badgeWidth).toBeLessThanOrEqual(boxW * 0.88 + 0.01);
      expect(layout.badgeHeight).toBeLessThanOrEqual(boxH * 0.78 + 0.01);
    }

    // Short labels keep a crisp single line when wide enough
    const shortLayout = layoutRoomLabelInBox({
      label: 'WC',
      boxWidth: 32,
      boxHeight: 28,
      maxFontPx: 6.2,
    });
    expect(shortLayout.lines).toEqual(['WC']);
    expect(shortLayout.badgeWidth).toBeLessThanOrEqual(32 * 0.88 + 0.01);
  });

  it('computes legible metric scale bars in cm and meters and rejects invalid geometry', () => {
    // Resolution 0.025 m/px, viewWidth = 240 px -> 6.0 m across 720 screen px => 120 px/m => 0.5 m = 60 px
    const barSmall = computeMapScaleBar({
      resolutionMPerPixel: 0.025,
      viewWidth: 240,
      canvasWidthPx: 720,
      maxWidthPx: 92,
    });
    expect(barSmall).toEqual({
      meters: 0.5,
      label: '50 cm',
      widthPx: 60,
    });

    // Larger wing: 20m wide across 800 px -> 40 px/m => 2 m = 80 px
    const barMeters = computeMapScaleBar({
      resolutionMPerPixel: 0.05,
      viewWidth: 400,
      canvasWidthPx: 800,
      maxWidthPx: 92,
    });
    expect(barMeters).toEqual({
      meters: 2,
      label: '2 m',
      widthPx: 80,
    });

    expect(
      computeMapScaleBar({
        resolutionMPerPixel: 0,
        viewWidth: 200,
        canvasWidthPx: 600,
      }),
    ).toBeNull();
    expect(
      computeMapScaleBar({
        resolutionMPerPixel: 0.025,
        viewWidth: -10,
        canvasWidthPx: 600,
      }),
    ).toBeNull();
  });

  it('fits map viewBox strictly isotropically without stretching on landscape or portrait viewports', () => {
    // Near-square map (200 x 207) inside landscape tablet viewport (900 x 640, padding 8 -> 892 x 632)
    const landscapeFit = computeIsotropicFittedBox({
      viewportWidth: 900,
      viewportHeight: 640,
      viewWidth: 200,
      viewHeight: 207,
      paddingPx: 8,
    });
    expect(landscapeFit).not.toBeNull();
    expect(landscapeFit!.height).toBeCloseTo(632, 6);
    expect(landscapeFit!.width).toBeLessThan(892);
    expect(landscapeFit!.width / 200).toBeCloseTo(landscapeFit!.height / 207, 6);

    // Wide map (360 x 180) inside portrait viewport (480 x 800, padding 8 -> 472 x 792)
    const portraitFit = computeIsotropicFittedBox({
      viewportWidth: 480,
      viewportHeight: 800,
      viewWidth: 360,
      viewHeight: 180,
      paddingPx: 8,
    });
    expect(portraitFit).not.toBeNull();
    expect(portraitFit!.width).toBeCloseTo(472, 6);
    expect(portraitFit!.height).toBeCloseTo(236, 6);
    expect(portraitFit!.width / 360).toBeCloseTo(portraitFit!.height / 180, 6);

    expect(
      computeIsotropicFittedBox({
        viewportWidth: 8,
        viewportHeight: 600,
        viewWidth: 200,
        viewHeight: 200,
      }),
    ).toBeNull();
    expect(
      computeIsotropicFittedBox({
        viewportWidth: 900,
        viewportHeight: 640,
        viewWidth: 0,
        viewHeight: 200,
      }),
    ).toBeNull();
    expect(
      computeIsotropicFittedBox({
        viewportWidth: 900,
        viewportHeight: 640,
        viewWidth: 200,
        viewHeight: -10,
      }),
    ).toBeNull();
  });

  it('guards BackendHospitalMap against reintroducing horizontal stretchX distortion', () => {
    const mapSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/components/map/BackendHospitalMap.tsx'),
      'utf8',
    );
    expect(mapSrc).toContain('computeIsotropicFittedBox');
    expect(mapSrc).not.toContain('stretchX');
  });
});
