/** @file Plays iOS clips and checks the native playhead if Expo's finish event is lost. */

import { createAudioPlayer, setAudioModeAsync, type AudioStatus } from 'expo-audio';
import { type SpeechDriver } from '@little-say/core';

/**
 * Play through silent mode. Release the owned player and status checks on every terminal path,
 * including cancellation, before the queue can start another word.
 */
export function audioPlayback(): SpeechDriver<string> {
  let cleanup: (() => void) | undefined;
  const stop = () => { const dispose = cleanup; cleanup = undefined; dispose?.(); };
  return {
    /** Replace this driver's clip and report completion or failure only while its request remains active. */
    speak(uri, done, failed) {
      stop();
      const player = createAudioPlayer({ uri }, { updateInterval: 100 });
      let active = true;
      let probe: ReturnType<typeof setInterval> | undefined;
      let subscription: ReturnType<typeof player.addListener> | undefined;
      const finish = (callback: () => void) => {
        if (!active) return;
        stop();
        callback();
      };
      const timeout = setTimeout(() => finish(failed), 3000);
      cleanup = () => {
        active = false; clearTimeout(timeout); clearInterval(probe);
        subscription?.remove();
        player.remove();
      };
      const observe = (status: AudioStatus) => {
        if (!active) return;
        if (status.isLoaded) clearTimeout(timeout);
        // Expo reports decoder/playback failures in error, independently of the platform state.
        if (status.error != null) finish(failed);
        else if (status.didJustFinish) finish(done);
      };
      try { subscription = player.addListener('playbackStatusUpdate', observe); }
      catch { finish(failed); return; }
      void setAudioModeAsync({ playsInSilentMode: true }).then(() => {
        if (!active) return;
        player.play();
        if (!active) return;
        // AVQueuePlayer pauses at the end of a non-looping clip. Periodic events can also
        // stop then, so read the live snapshot. Never advance on elapsed time or a pause alone.
        probe = setInterval(() => {
          if (!active) return;
          let status: AudioStatus;
          try { status = player.currentStatus; } catch { finish(failed); return; }
          observe(status);
          if (status.isLoaded && !status.playing && status.timeControlStatus === 'paused'
              && Number.isFinite(status.duration) && status.duration > 0
              && Number.isFinite(status.currentTime) && status.currentTime >= status.duration) finish(done);
        }, 250);
      }).catch(() => finish(failed));
    },
    /** Release the owned clip and suppress callbacks from cancelled playback. */
    stop,
  };
}
