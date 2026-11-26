const DEFAULT_LIVEKIT_SDK_URL =
  'https://mediassistrover.duckdns.org/vendor/livekit-client.umd.min.js';

export function buildDeliveryCameraWebViewHtml(params: {
  livekitUrl: string;
  livekitToken: string;
  robotId: string;
  sessionKey: string;
  sdkScriptUrl?: string;
}): string {
  const sdkUrl = params.sdkScriptUrl || DEFAULT_LIVEKIT_SDK_URL;
  const serializedConfig = JSON.stringify({
    livekitUrl: params.livekitUrl,
    livekitToken: params.livekitToken,
    robotId: params.robotId,
    sessionKey: params.sessionKey,
  });

  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: #04131E;
  }
  #stage {
    width: 100%; height: 100%;
    display: flex; align-items: center; justify-content: center;
    background: #04131E;
  }
  video {
    width: 100%; height: 100%;
    object-fit: contain;
    background: #04131E;
  }
</style>
</head>
<body>
<div id="stage">
  <video id="remote-video" autoplay muted playsinline webkit-playsinline></video>
</div>
<script src=${JSON.stringify(sdkUrl)}></script>
<script>
(function() {
  var CFG = ${serializedConfig};
  var videoEl = document.getElementById('remote-video');
  var room = null;
  var closed = false;
  var hasFirstFrame = false;
  var lastFrameAt = 0;
  var lastVideoCurrentTime = -1;
  var lastDecodedFrames = 0;
  var attachedTrack = null;
  var frameCallbackHandle = null;
  var frameLoopActive = false;
  var videoListenersBound = false;
  var initialFrameTimer = null;
  var watchdogTimer = null;
  var INITIAL_FRAME_TIMEOUT_MS = 15000;
  var STALE_FRAME_TIMEOUT_MS = 4500;

  function postStatus(status, message, diag) {
    var payload = JSON.stringify({
      type: 'camera_status',
      sessionKey: CFG.sessionKey,
      status: status,
      message: message || null,
      stage: diag && diag.stage ? diag.stage : null,
      videoWidth: diag && typeof diag.videoWidth === 'number' ? diag.videoWidth : null,
      videoHeight: diag && typeof diag.videoHeight === 'number' ? diag.videoHeight : null
    });
    try {
      if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
        window.ReactNativeWebView.postMessage(payload);
      }
    } catch (e) {}
    try {
      if (window.parent && window.parent !== window && typeof window.parent.postMessage === 'function') {
        window.parent.postMessage(payload, '*');
      }
    } catch (e) {}
  }

  function clearInitialFrameTimer() {
    if (initialFrameTimer) {
      clearTimeout(initialFrameTimer);
      initialFrameTimer = null;
    }
  }

  function startInitialFrameTimer() {
    clearInitialFrameTimer();
    if (closed || hasFirstFrame) return;
    initialFrameTimer = setTimeout(function() {
      initialFrameTimer = null;
      if (!closed && !hasFirstFrame) {
        postStatus(
          'stale',
          'Chưa nhận được khung hình đầu tiên từ camera robot. Bấm Kết nối lại để thử lại.',
          { stage: 'first_frame_timeout' }
        );
      }
    }, INITIAL_FRAME_TIMEOUT_MS);
  }

  function cancelFrameLoop() {
    frameLoopActive = false;
    if (frameCallbackHandle !== null && videoEl && typeof videoEl.cancelVideoFrameCallback === 'function') {
      try { videoEl.cancelVideoFrameCallback(frameCallbackHandle); } catch (e) {}
    }
    frameCallbackHandle = null;
  }

  function clearVideo() {
    hasFirstFrame = false;
    lastFrameAt = 0;
    lastVideoCurrentTime = -1;
    lastDecodedFrames = 0;
    if (attachedTrack && typeof attachedTrack.detach === 'function') {
      try { attachedTrack.detach(videoEl); } catch (e) {}
    }
    attachedTrack = null;
    cancelFrameLoop();
    try {
      if (videoEl.srcObject) {
        videoEl.srcObject = null;
      }
      videoEl.removeAttribute('src');
      if (typeof videoEl.load === 'function') {
        videoEl.load();
      }
    } catch (e) {}
  }

  function stopTimers() {
    clearInitialFrameTimer();
    if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null; }
  }

  function cleanup(status, message, stage) {
    if (closed) return;
    closed = true;
    stopTimers();
    clearVideo();
    if (room) {
      try { room.disconnect(); } catch (e) {}
      room = null;
    }
    if (status) {
      postStatus(status, message, stage ? { stage: stage } : null);
    }
  }

  function readDecodedFrameCount() {
    if (!videoEl) return 0;
    try {
      if (typeof videoEl.getVideoPlaybackQuality === 'function') {
        var quality = videoEl.getVideoPlaybackQuality();
        if (quality && typeof quality.totalVideoFrames === 'number' && Number.isFinite(quality.totalVideoFrames)) {
          return quality.totalVideoFrames;
        }
      }
    } catch (e) {}
    if (typeof videoEl.webkitDecodedFrameCount === 'number' && Number.isFinite(videoEl.webkitDecodedFrameCount)) {
      return videoEl.webkitDecodedFrameCount;
    }
    return 0;
  }

  function hasRenderableVideoDimensions() {
    return Boolean(videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0);
  }

  function markFrameSeen() {
    if (closed) return;
    if (!hasRenderableVideoDimensions()) return;
    lastFrameAt = performance.now();
    if (typeof videoEl.currentTime === 'number' && Number.isFinite(videoEl.currentTime)) {
      lastVideoCurrentTime = videoEl.currentTime;
    }
    var decodedNow = readDecodedFrameCount();
    if (decodedNow > lastDecodedFrames) {
      lastDecodedFrames = decodedNow;
    }
    if (!hasFirstFrame) {
      hasFirstFrame = true;
      clearInitialFrameTimer();
      postStatus('live', null, {
        stage: 'frame_rendered',
        videoWidth: videoEl.videoWidth,
        videoHeight: videoEl.videoHeight
      });
    }
  }

  function tryPlayVideo() {
    if (closed || !videoEl) return;
    videoEl.muted = true;
    try { videoEl.defaultMuted = true; } catch (e) {}
    try { videoEl.playsInline = true; } catch (e) {}
    if (typeof videoEl.play === 'function') {
      try {
        var playPromise = videoEl.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise.then(function() { markFrameSeen(); }).catch(function() {});
        }
      } catch (e) {}
    }
  }

  function ensureFrameWatchLoop() {
    if (closed || !videoEl) return;
    if (!videoListenersBound) {
      videoListenersBound = true;
      var onPlayable = function() {
        if (videoEl.paused) {
          tryPlayVideo();
        }
        markFrameSeen();
      };
      videoEl.addEventListener('loadedmetadata', onPlayable);
      videoEl.addEventListener('canplay', onPlayable);
      videoEl.addEventListener('playing', markFrameSeen);
      videoEl.addEventListener('loadeddata', markFrameSeen);
      videoEl.addEventListener('resize', markFrameSeen);
      videoEl.addEventListener('timeupdate', markFrameSeen);
    }
    if (!frameLoopActive && typeof videoEl.requestVideoFrameCallback === 'function') {
      frameLoopActive = true;
      var onFrame = function() {
        if (closed || !frameLoopActive) return;
        markFrameSeen();
        frameCallbackHandle = videoEl.requestVideoFrameCallback(onFrame);
      };
      frameCallbackHandle = videoEl.requestVideoFrameCallback(onFrame);
    }
  }

  function attachVideoTrack(track) {
    if (closed || !track || !videoEl) return;
    videoEl.muted = true;
    try { videoEl.defaultMuted = true; } catch (e) {}
    if (attachedTrack !== track || !videoEl.srcObject) {
      if (attachedTrack && attachedTrack !== track && typeof attachedTrack.detach === 'function') {
        try { attachedTrack.detach(videoEl); } catch (e) {}
      }
      attachedTrack = track;
      if (typeof track.attach === 'function') {
        track.attach(videoEl);
      }
    }
    cancelFrameLoop();
    ensureFrameWatchLoop();
    tryPlayVideo();
    markFrameSeen();
  }

  function isTargetRobot(participant) {
    if (!participant || !participant.identity) return false;
    var expected = 'robot-' + CFG.robotId;
    return (
      participant.identity === expected ||
      String(participant.identity).toLowerCase() === String(expected).toLowerCase()
    );
  }

  function isVideoPublication(pub) {
    if (!pub) return false;
    return pub.kind === 'video' || (window.LivekitClient && window.LivekitClient.Track && pub.kind === window.LivekitClient.Track.Kind.Video);
  }

  function enforceVideoOnly(pub, participant) {
    if (!pub) return;
    var isTarget = isTargetRobot(participant);
    var isVideo = isVideoPublication(pub);
    if (!isTarget || !isVideo) {
      if (pub.isSubscribed && typeof pub.setSubscribed === 'function') {
        try { pub.setSubscribed(false); } catch (e) {}
      }
      return;
    }
    if (!pub.isSubscribed && typeof pub.setSubscribed === 'function') {
      try { pub.setSubscribed(true); } catch (e) {}
    }
    if (typeof pub.setEnabled === 'function') {
      try { pub.setEnabled(true); } catch (e) {}
    }
    var existingTrack = pub.track || pub.videoTrack || null;
    if (existingTrack) {
      attachVideoTrack(existingTrack);
    }
  }

  function syncRemoteTracks() {
    if (!room || !room.remoteParticipants) return;
    room.remoteParticipants.forEach(function(participant) {
      if (!participant || !participant.trackPublications) return;
      participant.trackPublications.forEach(function(pub) {
        enforceVideoOnly(pub, participant);
      });
    });
  }

  function handleParentMessage(event) {
    try {
      var msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      if (msg && msg.type === 'disconnect') {
        cleanup(null, null, 'parent_disconnect');
      }
    } catch (e) {}
  }
  window.__disconnectLiveKit = function() {
    cleanup(null, null, 'native_unmount');
  };
  window.addEventListener('message', handleParentMessage);
  if (document && typeof document.addEventListener === 'function') {
    document.addEventListener('message', handleParentMessage);
  }
  window.addEventListener('beforeunload', function() { cleanup(null, null, 'beforeunload'); });
  window.addEventListener('pagehide', function() { cleanup(null, null, 'pagehide'); });

  async function start() {
    var LivekitClient = window.LivekitClient;
    if (!LivekitClient || !LivekitClient.Room) {
      cleanup('network_error', 'Không tải được thư viện xem camera LiveKit.', 'sdk_missing');
      return;
    }
    ensureFrameWatchLoop();
    watchdogTimer = setInterval(function() {
      if (closed) return;
      if (!hasFirstFrame) {
        if (hasRenderableVideoDimensions() && !videoEl.paused && (videoEl.readyState === undefined || videoEl.readyState >= 2)) {
          markFrameSeen();
        }
        return;
      }
      if (typeof videoEl.currentTime === 'number' && Number.isFinite(videoEl.currentTime) && !videoEl.paused) {
        if (lastVideoCurrentTime >= 0 && videoEl.currentTime > lastVideoCurrentTime) {
          lastVideoCurrentTime = videoEl.currentTime;
          lastFrameAt = performance.now();
        }
      }
      var decodedNow = readDecodedFrameCount();
      if (decodedNow > lastDecodedFrames) {
        lastDecodedFrames = decodedNow;
        lastFrameAt = performance.now();
      }
      if (performance.now() - lastFrameAt > STALE_FRAME_TIMEOUT_MS) {
        hasFirstFrame = false;
        postStatus(
          'stale',
          'Hình ảnh camera bị đứng (không cập nhật khung hình mới).',
          { stage: 'frame_watchdog_stale' }
        );
      }
    }, 500);

    room = new LivekitClient.Room({
      adaptiveStream: false,
      dynacast: true
    });

    room.on(LivekitClient.RoomEvent.TrackPublished, enforceVideoOnly);
    room.on(LivekitClient.RoomEvent.ParticipantConnected, function(participant) {
      if (!participant || !participant.trackPublications) return;
      participant.trackPublications.forEach(function(pub) {
        enforceVideoOnly(pub, participant);
      });
    });
    room.on(LivekitClient.RoomEvent.TrackSubscribed, function(track, pub, participant) {
      var trackIsVideo = track && (track.kind === 'video' || (LivekitClient.Track && track.kind === LivekitClient.Track.Kind.Video));
      if (!isTargetRobot(participant) || !trackIsVideo) {
        if (pub && typeof pub.setSubscribed === 'function') {
          try { pub.setSubscribed(false); } catch (e) {}
        }
        return;
      }
      attachVideoTrack(track);
    });
    room.on(LivekitClient.RoomEvent.TrackUnsubscribed, function(track, pub, participant) {
      try { if (track && typeof track.detach === 'function') track.detach(videoEl); } catch (e) {}
      var trackIsVideo = track && (track.kind === 'video' || (LivekitClient.Track && track.kind === LivekitClient.Track.Kind.Video));
      if (isTargetRobot(participant) && trackIsVideo) {
        clearVideo();
        postStatus('stale', 'Đã mất tín hiệu camera từ robot.', { stage: 'track_unsubscribed' });
      }
    });
    if (LivekitClient.RoomEvent.TrackUnmuted) {
      room.on(LivekitClient.RoomEvent.TrackUnmuted, function(pub, participant) {
        enforceVideoOnly(pub, participant);
      });
    }
    room.on(LivekitClient.RoomEvent.Reconnecting, function() {
      if (!closed) {
        clearInitialFrameTimer();
        clearVideo();
        postStatus('connecting', null, { stage: 'reconnecting' });
      }
    });
    room.on(LivekitClient.RoomEvent.Connected, function() {
      if (closed) return;
      syncRemoteTracks();
      if (!hasFirstFrame) {
        startInitialFrameTimer();
      }
    });
    room.on(LivekitClient.RoomEvent.Reconnected, function() {
      if (closed) return;
      syncRemoteTracks();
      if (!hasFirstFrame) {
        startInitialFrameTimer();
      }
    });
    room.on(LivekitClient.RoomEvent.Disconnected, function(reason) {
      if (closed) return;
      clearInitialFrameTimer();
      var dup = LivekitClient.DisconnectReason && reason === LivekitClient.DisconnectReason.DUPLICATE_IDENTITY;
      clearVideo();
      postStatus(
        dup ? 'stale' : 'network_error',
        dup ? 'Camera đang được mở trên thiết bị khác. Bấm Kết nối lại để tiếp tục.' : 'Kết nối camera LiveKit đã bị ngắt.',
        { stage: dup ? 'duplicate_identity' : 'room_disconnected' }
      );
    });

    try {
      await room.connect(CFG.livekitUrl, CFG.livekitToken, {
        autoSubscribe: false,
        maxRetries: 2,
        peerConnectionTimeout: 12000,
        websocketTimeout: 12000,
        rtcConfig: { iceTransportPolicy: 'all' }
      });
      if (!closed) {
        syncRemoteTracks();
        if (!hasFirstFrame) {
          startInitialFrameTimer();
        }
      }
    } catch (err) {
      cleanup(
        'network_error',
        (err && err.message) ? err.message : 'Không thể kết nối luồng video LiveKit.',
        'room_connect_failed'
      );
    }
  }

  if (window.LivekitClient || !document || typeof document.createElement !== 'function' || !document.head) {
    start();
  } else {
    var fallbackScript = document.createElement('script');
    fallbackScript.src = 'https://unpkg.com/livekit-client@2.13.5/dist/livekit-client.umd.js';
    fallbackScript.onload = function() { start(); };
    fallbackScript.onerror = function() { start(); };
    document.head.appendChild(fallbackScript);
  }
})();
</script>
</body>
</html>`;
}
