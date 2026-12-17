import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-constants', () => ({
  default: {
    expoConfig: {
      hostUri: '127.0.0.1:8081',
    },
  },
}));

import {
  VOICE_SPEAKING_WINDOW_MS,
  buildNavigationLegKey,
  computeVoiceSpeakingWindowMs,
  isNavigationGuidanceActive,
  isSosReturnMapStep,
  resolveRobotDisplayMode,
  resolveRobotFaceExpression,
} from '../src/features/patient/robotDisplayMode';
import type { NavigationGuidanceResult } from '../src/features/navigation/navigationGuidance';
import {
  REMOTE_API_BASE,
  buildNavigationGuidanceFromRaw,
  robotMapService,
  type ActiveVoiceInteractionSummary,
} from '../src/services/api/robotMapService';

const SAMPLE_VOICE: ActiveVoiceInteractionSummary = {
  voiceInteractionId: '11111111-1111-4111-8111-111111111111',
  robotId: '22222222-2222-4222-8222-222222222222',
  status: 'ACTIVE',
  startedAt: '2026-11-19T09:59:50.000Z',
  detectedIntent: null,
  latestCommandId: '33333333-3333-4333-8333-333333333333',
  lastUserText: 'Phòng xét nghiệm ở đâu?',
  lastAnswerText: 'Tôi có thể dẫn bạn đến phòng xét nghiệm.',
  lastIntentCode: 'ASK_LOCATION',
  lastCommandAt: '2026-11-19T10:00:00.000Z',
};

describe('robotDisplayMode', () => {
  it('shows robot_face when idle or during basic voice conversation without navigation', () => {
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: null,
        activeVoice: null,
        manualMapPreference: false,
      }),
    ).toBe('robot_face');

    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: { state: 'IDLE', primaryText: 'Chưa có lộ trình', secondaryText: '' },
        selectedStepType: null,
        activeVoice: SAMPLE_VOICE,
        manualMapPreference: false,
      }),
    ).toBe('robot_face');

    // Manual map toggle works ONLY when truly idle (no active voice conversation or INTERACT step)
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: null,
        activeVoice: null,
        manualMapPreference: true,
      }),
    ).toBe('idle_map');
  });

  it('locks strictly to robot_face during active voice conversation or INTERACT step (even with manualMapPreference or stale path)', () => {
    // Active voice conversation ignores manualMapPreference
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: null,
        activeVoice: SAMPLE_VOICE,
        manualMapPreference: true,
      }),
    ).toBe('robot_face');

    // INTERACT step (e.g., ANNOUNCE_INVITATION or ANNOUNCE_ARRIVAL) locks robot_face even if stale path remains
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: true,
        guidance: {
          state: 'TRACKING',
          direction: 'STRAIGHT',
          primaryText: 'Đi thẳng',
          secondaryText: 'Phòng 01',
        },
        selectedStepType: 'INTERACT',
        activeVoice: null,
        manualMapPreference: true,
      }),
    ).toBe('robot_face');
  });

  it('strictly prioritizes navigation_map over robot_face when guidance / turn-by-turn left-right cues or MOVE step start', () => {
    const leftTurnGuidance: NavigationGuidanceResult = {
      state: 'TRACKING',
      direction: 'LEFT',
      distanceCm: 65,
      remainingCm: 180,
      primaryText: 'Còn 65 cm, rẽ trái',
      secondaryText: 'Phòng xét nghiệm · Còn 180 cm',
      speechText: 'Chuẩn bị rẽ trái.',
      promptKey: 'NAVIGATION_LEFT',
    };
    const rightTurnGuidance: NavigationGuidanceResult = {
      state: 'TRACKING',
      direction: 'RIGHT',
      distanceCm: 50,
      remainingCm: 120,
      primaryText: 'Còn 50 cm, rẽ phải',
      secondaryText: 'Nhà thuốc · Còn 120 cm',
      speechText: 'Chuẩn bị rẽ phải.',
      promptKey: 'NAVIGATION_RIGHT',
    };

    // Even if activeVoice is still truthy, LEFT/RIGHT spoken guidance forces map immediately
    expect(isNavigationGuidanceActive({ hasPlannedPath: true, guidance: leftTurnGuidance })).toBe(true);
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: true,
        guidance: leftTurnGuidance,
        selectedStepType: 'MOVE',
        activeVoice: SAMPLE_VOICE,
        manualMapPreference: false,
      }),
    ).toBe('navigation_map');

    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: rightTurnGuidance,
        selectedStepType: null,
        activeVoice: SAMPLE_VOICE,
      }),
    ).toBe('navigation_map');

    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: { state: 'WAITING_FOR_POSE', primaryText: 'Đang chờ vị trí', secondaryText: '' },
        selectedStepType: 'MOVE',
        activeVoice: null,
      }),
    ).toBe('navigation_map');

    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: true,
        guidance: { state: 'ARRIVED', primaryText: 'Đã đến', secondaryText: '' },
        selectedStepType: 'MOVE',
        activeVoice: null,
      }),
    ).toBe('robot_face');

    // SLAM pose jittering around destination stays latched on robot_face once arrived
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: true,
        guidance: rightTurnGuidance,
        selectedStepType: 'MOVE',
        hasArrivedAtDestination: true,
        activeVoice: null,
      }),
    ).toBe('robot_face');

    // Transitioning out of MOVE to INTERACT / IDLE returns deterministically to robot_face even with stale path
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: true,
        guidance: rightTurnGuidance,
        selectedStepType: null,
        robotStatus: 'IDLE',
        activeVoice: null,
      }),
    ).toBe('robot_face');

    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: 'MOVE',
        activeVoice: SAMPLE_VOICE,
      }),
    ).toBe('navigation_map');
  });

  it('builds stable leg keys and prevents stale fallback plan revival when guidance is IDLE', () => {
    const legWithoutPlan = buildNavigationLegKey({
      activeJobId: 'job-1',
      selectedJobStepId: 'step-move-1',
      selectedStepType: 'MOVE',
      plannedPath: null,
    });
    const legWithPlan = buildNavigationLegKey({
      activeJobId: 'job-1',
      selectedJobStepId: 'step-move-1',
      selectedStepType: 'MOVE',
      plannedPath: [
        { xM: 0, yM: 0 },
        { xM: 1, yM: 2 },
      ],
    });
    expect(legWithoutPlan).toBe(legWithPlan);
    expect(
      buildNavigationLegKey({
        activeJobId: 'job-1',
        selectedJobStepId: 'step-interact-2',
        selectedStepType: 'INTERACT',
        plannedPath: [
          { xM: 0, yM: 0 },
          { xM: 1, yM: 2 },
        ],
      }),
    ).toBeNull();

    const staleFallbackPlan = {
      endpointId: 'ep-1',
      endpointName: 'Phòng 01',
      points: [
        { xM: 0, yM: 0 },
        { xM: 2, yM: 0 },
      ],
    };

    const idleGuidanceResult = buildNavigationGuidanceFromRaw(staleFallbackPlan, {
      state: 'IDLE',
      plan: null,
    });
    expect(idleGuidanceResult).toEqual({
      navigationPlan: null,
      planEndpointId: null,
      planEndpointName: null,
      backendGuidance: null,
    });

    const stoppedGuidanceResult = buildNavigationGuidanceFromRaw(staleFallbackPlan, {
      state: 'STOPPED',
    });
    expect(stoppedGuidanceResult).toEqual({
      navigationPlan: null,
      planEndpointId: null,
      planEndpointName: null,
      backendGuidance: null,
    });

    // Server can return state: "STOPPED" with a non-null previous job's plan attached
    const stoppedWithStalePlan = buildNavigationGuidanceFromRaw(null, {
      state: 'STOPPED',
      plan: {
        jobId: 'old-job-1',
        jobStepId: 'old-step-1',
        endpointId: 'ep-old',
        endpointName: 'Lễ tân',
        points: [
          { xM: 1.75, yM: 0.17 },
          { xM: 2.16, yM: -0.02 },
        ],
      },
    });
    expect(stoppedWithStalePlan).toEqual({
      navigationPlan: null,
      planEndpointId: null,
      planEndpointName: null,
      backendGuidance: null,
    });

    // Stale TRACKING plan from a different job/step is rejected when expectedScope specifies current MOVE step
    const crossJobStaleTracking = buildNavigationGuidanceFromRaw(
      null,
      {
        state: 'TRACKING',
        direction: 'STRAIGHT',
        remainingCm: 5,
        text: 'Đi thẳng 5 cm',
        plan: {
          jobId: 'old-job-1',
          jobStepId: 'old-step-1',
          endpointId: 'ep-old',
          endpointName: 'Lễ tân',
          points: [
            { xM: 1.39, yM: 3.57 },
            { xM: 1.41, yM: 3.55 },
          ],
        },
      },
      {
        activeJobId: 'new-job-2',
        selectedJobStepId: 'new-step-2',
      },
    );
    expect(crossJobStaleTracking).toEqual({
      navigationPlan: null,
      planEndpointId: null,
      planEndpointName: null,
      backendGuidance: null,
    });

    // Matching jobId & jobStepId is accepted
    const matchingTracking = buildNavigationGuidanceFromRaw(
      null,
      {
        state: 'TRACKING',
        direction: 'RIGHT',
        distanceCm: 4,
        remainingCm: 42,
        text: 'Còn 4 cm, rẽ phải',
        plan: {
          jobId: 'new-job-2',
          jobStepId: 'new-step-2',
          endpointId: 'ep-new',
          endpointName: 'Phòng trị liệu',
          points: [
            { xM: 1.15, yM: 2.27 },
            { xM: 0.6, yM: 1.84 },
            { xM: 0.33, yM: 2.12 },
          ],
        },
      },
      {
        activeJobId: 'new-job-2',
        selectedJobStepId: 'new-step-2',
      },
    );
    expect(matchingTracking.navigationPlan).toHaveLength(3);
    expect(matchingTracking.planEndpointName).toBe('Phòng trị liệu');
    expect(matchingTracking.backendGuidance?.state).toBe('TRACKING');

    const activeGuidanceResult = buildNavigationGuidanceFromRaw(staleFallbackPlan, {
      state: 'TRACKING',
      direction: 'STRAIGHT',
      remainingCm: 150,
      text: 'Đi thẳng 1,5 m',
    });
    expect(activeGuidanceResult.navigationPlan).toHaveLength(2);
    expect(activeGuidanceResult.backendGuidance?.state).toBe('TRACKING');
  });

  it('gives auth_overlay highest precedence over both navigation_map and robot_face', () => {
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: true,
        hasPlannedPath: true,
        guidance: {
          state: 'TRACKING',
          direction: 'LEFT',
          primaryText: 'Rẽ trái',
          secondaryText: '',
        },
        selectedStepType: 'AUTHENTICATE',
        activeVoice: SAMPLE_VOICE,
      }),
    ).toBe('auth_overlay');
  });
});

describe('resolveRobotFaceExpression', () => {
  const baseTime = Date.parse('2026-11-19T10:00:05.000Z');

  it('resolves idle, speaking, listening, and happy expressions accurately', () => {
    expect(resolveRobotFaceExpression(null, baseTime)).toBe('idle');

    // Within speaking window of lastAnswerText -> speaking
    expect(resolveRobotFaceExpression(SAMPLE_VOICE, baseTime)).toBe('speaking');

    // Past speaking window -> listening
    expect(
      resolveRobotFaceExpression(SAMPLE_VOICE, baseTime + VOICE_SPEAKING_WINDOW_MS + 1_000),
    ).toBe('listening');

    // Active voice without answer yet -> listening
    expect(
      resolveRobotFaceExpression(
        {
          ...SAMPLE_VOICE,
          latestCommandId: null,
          lastUserText: null,
          lastAnswerText: null,
          lastIntentCode: null,
          lastCommandAt: null,
        },
        baseTime,
      ),
    ).toBe('listening');

    // GREETING or FAREWELL -> happy
    expect(
      resolveRobotFaceExpression({ ...SAMPLE_VOICE, lastIntentCode: 'GREETING' }, baseTime),
    ).toBe('happy');
    expect(
      resolveRobotFaceExpression({ ...SAMPLE_VOICE, lastIntentCode: 'FAREWELL' }, baseTime),
    ).toBe('happy');

    // RECEIVED command before answer_text is ready -> thinking
    expect(
      resolveRobotFaceExpression(
        {
          ...SAMPLE_VOICE,
          latestCommandStatus: 'RECEIVED',
          lastAnswerText: null,
        },
        baseTime,
      ),
    ).toBe('thinking');

    // Short answer finishes speaking dynamically and returns to idle when session is COMPLETED
    const shortWin = computeVoiceSpeakingWindowMs('Đã nhận yêu cầu dẫn đường.');
    expect(shortWin).toBeLessThan(VOICE_SPEAKING_WINDOW_MS);
    expect(
      resolveRobotFaceExpression(
        {
          ...SAMPLE_VOICE,
          status: 'COMPLETED',
          lastAnswerText: 'Đã nhận yêu cầu dẫn đường.',
        },
        Date.parse('2026-11-19T10:00:00.000Z') + shortWin + 500,
      ),
    ).toBe('idle');

    // Job INTERACT speech (invitation & arrival)
    expect(
      resolveRobotFaceExpression(
        {
          ...SAMPLE_VOICE,
          source: 'job_interact',
          lastIntentCode: 'INVITATION_SPEECH',
          lastAnswerText: 'Mời bạn đi theo tôi.',
          speechPlaybackCompleted: false,
        },
        Date.parse(SAMPLE_VOICE.lastCommandAt!) + 1_000,
      ),
    ).toBe('speaking');
    expect(
      resolveRobotFaceExpression(
        {
          ...SAMPLE_VOICE,
          source: 'job_interact',
          lastIntentCode: 'ARRIVAL_SPEECH',
          lastAnswerText: 'Đã đến lễ tân rồi ạ.',
          speechPlaybackCompleted: true,
        },
        baseTime,
      ),
    ).toBe('happy');
  });

  it('refreshes command detail when status upgrades from RECEIVED to RESOLVED and loads job INTERACT speech', async () => {
    robotMapService.resetViewerCache();
    const originalFetch = globalThis.fetch;
    let commandPhase: 'RECEIVED' | 'RESOLVED' = 'RECEIVED';
    let detailCalls = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${REMOTE_API_BASE}/auth/login`) {
        return new Response(JSON.stringify({ accessToken: 'tok-voice-rt' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', Date: 'Tue, 01 Dec 2026 08:00:10 GMT' },
        });
      }
      if (url.startsWith(`${REMOTE_API_BASE}/voice/interactions?robotId=robot-rt&page=0&size=1`)) {
        return new Response(
          JSON.stringify({
            content: [
              {
                voiceInteractionId: 'int-1',
                robotId: 'robot-rt',
                status: commandPhase === 'RECEIVED' ? 'ACTIVE' : 'COMPLETED',
                startedAt: '2026-12-01T08:00:00Z',
                endedAt: commandPhase === 'RESOLVED' ? '2026-12-01T08:00:08Z' : null,
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json', Date: 'Tue, 01 Dec 2026 08:00:10 GMT' },
          },
        );
      }
      if (url === `${REMOTE_API_BASE}/voice/commands?interactionId=int-1&page=0&size=1`) {
        return new Response(
          JSON.stringify({
            content: [
              {
                voiceCommandId: 'cmd-1',
                voiceInteractionId: 'int-1',
                status: commandPhase,
                intentCode: commandPhase === 'RESOLVED' ? 'ESCORT_CONFIRMATION' : null,
                rawDataAvailable: true,
                receivedAt: '2026-12-01T08:00:02Z',
                processedAt: commandPhase === 'RESOLVED' ? '2026-12-01T08:00:08Z' : null,
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json', Date: 'Tue, 01 Dec 2026 08:00:10 GMT' },
          },
        );
      }
      if (url === `${REMOTE_API_BASE}/voice/commands/cmd-1`) {
        detailCalls += 1;
        return new Response(
          JSON.stringify({
            voiceCommandId: 'cmd-1',
            status: commandPhase,
            rawText: 'Dẫn tôi đến lễ tân.',
            parameters:
              commandPhase === 'RESOLVED'
                ? { answer_text: 'Đã nhận yêu cầu dẫn đường.', speech_playback_completed: false }
                : {},
            receivedAt: '2026-12-01T08:00:02Z',
            processedAt: commandPhase === 'RESOLVED' ? '2026-12-01T08:00:08Z' : null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === `${REMOTE_API_BASE}/jobs/job-interact-1`) {
        return new Response(
          JSON.stringify({
            job: {
              jobId: 'job-interact-1',
              robotId: 'robot-rt',
              inputJson: { arrival_text: 'Đã đến lễ tân rồi ạ.' },
            },
            steps: [
              {
                jobStepId: 'step-invite-1',
                stepCodeSnapshot: 'ANNOUNCE_INVITATION',
                stepTypeSnapshot: 'INTERACT',
                status: 'RUNNING',
                startedAt: '2026-12-01T08:00:09Z',
                resolvedInputsJson: {
                  action: 'SPEAK',
                  prompt_key: 'VOICE_INVITATION',
                  data: { text: 'Mời bạn đi theo tôi.' },
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const pendingTurn = await robotMapService.loadActiveVoiceInteraction('robot-rt', {
        includeRecentCompletedMs: 5_500,
      });
      expect(pendingTurn?.latestCommandStatus).toBe('RECEIVED');
      expect(pendingTurn?.lastUserText).toBe('Dẫn tôi đến lễ tân.');
      expect(pendingTurn?.lastAnswerText).toBeNull();

      // Upgrade to RESOLVED + COMPLETED within 5.5s grace window -> must re-fetch detail & surface answer_text!
      commandPhase = 'RESOLVED';
      const resolvedTurn = await robotMapService.loadActiveVoiceInteraction('robot-rt', {
        includeRecentCompletedMs: 5_500,
      });
      expect(detailCalls).toBe(2);
      expect(resolvedTurn?.status).toBe('COMPLETED');
      expect(resolvedTurn?.lastAnswerText).toBe('Đã nhận yêu cầu dẫn đường.');

      const stepSpeech = await robotMapService.loadActiveJobInteractSpeech({
        jobId: 'job-interact-1',
        selectedJobStepId: 'step-invite-1',
        selectedStepCode: 'ANNOUNCE_INVITATION',
        robotId: 'robot-rt',
      });
      expect(stepSpeech?.source).toBe('job_interact');
      expect(stepSpeech?.lastAnswerText).toBe('Mời bạn đi theo tôi.');
    } finally {
      globalThis.fetch = originalFetch;
      robotMapService.resetViewerCache();
    }
  });

  it('keeps the tablet on Map across SOS return steps and switches to navigation_map on MOVE_SOS', () => {
    expect(isSosReturnMapStep('PREPARE_SOS')).toBe(true);
    expect(isSosReturnMapStep('ANNOUNCE_RETURN_SOS')).toBe(true);
    expect(isSosReturnMapStep('MOVE_SOS')).toBe(true);
    expect(isSosReturnMapStep('ARRIVAL_SOS')).toBe(true);
    expect(isSosReturnMapStep('AUTH_RECEIVER')).toBe(false);
    expect(isSosReturnMapStep(null)).toBe(false);

    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: 'INTERACT',
        selectedStepCode: 'ANNOUNCE_RETURN_SOS',
        activeVoice: SAMPLE_VOICE,
        manualMapPreference: false,
      }),
    ).toBe('idle_map');

    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: null,
        selectedStepCode: 'PREPARE_SOS',
        activeVoice: null,
        manualMapPreference: false,
      }),
    ).toBe('idle_map');

    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: null,
        selectedStepCode: 'MOVE_SOS',
        activeVoice: SAMPLE_VOICE,
        manualMapPreference: false,
      }),
    ).toBe('navigation_map');
  });

  it('switches to navigation_map for stationary voice walking directions and returns to robot_face when cleared', () => {
    // Active voice conversation with stationary directions -> opens map
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: null,
        robotStatus: 'IDLE',
        hasVoiceDirections: true,
        activeVoice: SAMPLE_VOICE,
        manualMapPreference: false,
      }),
    ).toBe('navigation_map');

    // Once cleared (DELETE -> hasVoiceDirections: false), returns to robot_face immediately
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: null,
        robotStatus: 'IDLE',
        hasVoiceDirections: false,
        activeVoice: SAMPLE_VOICE,
        manualMapPreference: false,
      }),
    ).toBe('robot_face');

    // Yields to auth overlay, SOS return steps, and active job INTERACT steps
    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: true,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: null,
        robotStatus: 'IDLE',
        hasVoiceDirections: true,
        activeVoice: SAMPLE_VOICE,
        manualMapPreference: false,
      }),
    ).toBe('auth_overlay');

    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: 'INTERACT',
        selectedStepCode: 'ANNOUNCE_RETURN_SOS',
        robotStatus: 'BUSY',
        hasVoiceDirections: true,
        activeVoice: SAMPLE_VOICE,
        manualMapPreference: false,
      }),
    ).toBe('idle_map');

    expect(
      resolveRobotDisplayMode({
        hasAuthOverlay: false,
        hasPlannedPath: false,
        guidance: null,
        selectedStepType: 'INTERACT',
        activeJobId: 'job-interact-active',
        robotStatus: 'BUSY',
        hasVoiceDirections: true,
        activeVoice: SAMPLE_VOICE,
        manualMapPreference: false,
      }),
    ).toBe('robot_face');
  });
});
