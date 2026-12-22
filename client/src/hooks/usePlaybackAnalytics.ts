import { useEffect, useRef } from 'react';
import { usePlayerStore } from '../stores/playerStore';
import { timeStore } from './useAudioEngine';
import { initDB } from '../lib/db';
import { PlaySession } from '../types';

export const usePlaybackAnalytics = () => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  const activeTrackIdRef = useRef<string | null>(null);
  const startTimeRef = useRef<number>(0);
  const accumulatedTimeRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const trackDurationRef = useRef<number>(0);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const currentTrackRef = useRef(currentTrack);
  const hasTriggeredAutoQueueRef = useRef<string | null>(null);

  isPlayingRef.current = isPlaying;
  currentTrackRef.current = currentTrack;

  // Write session and update track stats in a single atomic transaction
  const saveSession = async (trackId: string, durationSec: number, totalDuration: number) => {
    if (durationSec < 2) return; // Ignore very short clicks

    const hasValidDuration = totalDuration > 0;
    const completed = hasValidDuration && durationSec >= totalDuration * 0.8;
    const skipped = hasValidDuration && durationSec < totalDuration * 0.3;

    const session: Omit<PlaySession, 'id'> = {
      trackId,
      startTime: startTimeRef.current,
      duration: Math.round(durationSec),
      completed,
      skipped,
    };

    try {
      const db = await initDB();
      const tx = db.transaction(['playSessions', 'tracks'], 'readwrite');
      const sessionStore = tx.objectStore('playSessions');
      const trackStore = tx.objectStore('tracks');

      await sessionStore.add(session);
      const track = await trackStore.get(trackId);
      if (track) {
        track.playCount = (track.playCount || 0) + (completed ? 1 : 0);
        track.skipCount = (track.skipCount || 0) + (skipped ? 1 : 0);
        track.lastPlayedAt = Date.now();
        track.totalListenDuration = (track.totalListenDuration || 0) + Math.round(durationSec);
        await trackStore.put(track);
      }
      await tx.done;

      // Invalidate recommendation cache
      import('../services/recommendationEngine').then(({ recommendationEngine }) =>
        recommendationEngine.invalidateCache()
      ).catch(() => {});
    } catch (err) {
      console.error('Failed to save playback session:', err);
    }
  };

  // Flush previous track & initialize state when track changes
  useEffect(() => {
    if (!currentTrack) {
      if (activeTrackIdRef.current && accumulatedTimeRef.current >= 2) {
        saveSession(activeTrackIdRef.current, accumulatedTimeRef.current, trackDurationRef.current);
      }
      activeTrackIdRef.current = null;
      accumulatedTimeRef.current = 0;
      trackDurationRef.current = 0;
      hasTriggeredAutoQueueRef.current = null;
      return;
    }

    if (activeTrackIdRef.current !== currentTrack.id) {
      if (activeTrackIdRef.current) {
        saveSession(activeTrackIdRef.current, accumulatedTimeRef.current, trackDurationRef.current);
      }

      activeTrackIdRef.current = currentTrack.id;
      startTimeRef.current = Date.now();
      accumulatedTimeRef.current = 0;
      lastTimeRef.current = timeStore.getCurrentTime();
      trackDurationRef.current = currentTrack.duration || timeStore.getDuration() || 0;
      hasTriggeredAutoQueueRef.current = null;
    }
  }, [currentTrack]);

  // Subscribe directly to external timeStore to avoid ~30fps React re-renders
  useEffect(() => {
    const onTick = () => {
      const track = currentTrackRef.current;
      if (!track || activeTrackIdRef.current !== track.id) return;

      const { currentTime, duration } = timeStore.getSnapshot();
      if (duration > 0) {
        trackDurationRef.current = duration;
      }

      if (isPlayingRef.current) {
        const delta = currentTime - lastTimeRef.current;
        if (delta > 0 && delta < 2.0) {
          accumulatedTimeRef.current += delta;
        }
        lastTimeRef.current = currentTime;

        const effectiveDuration = trackDurationRef.current;
        if (effectiveDuration > 0 && currentTime >= effectiveDuration * 0.8) {
          const playerState = usePlayerStore.getState();
          const remainingInQueue = playerState.queue.length - playerState.activeQueueIndex;
          if (remainingInQueue < 2 && hasTriggeredAutoQueueRef.current !== track.id && playerState.autoplay) {
            hasTriggeredAutoQueueRef.current = track.id;
            import('../services/smartQueueService')
              .then(({ SmartQueueService }) => SmartQueueService.triggerAutoQueue(track))
              .catch(() => {});
          }
        }
      } else {
        lastTimeRef.current = currentTime;
      }
    };

    const unsubscribe = timeStore.subscribe(onTick);
    const handlePageHide = () => {
      if (activeTrackIdRef.current && accumulatedTimeRef.current >= 2) {
        saveSession(activeTrackIdRef.current, accumulatedTimeRef.current, trackDurationRef.current);
        accumulatedTimeRef.current = 0;
      }
    };
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', handlePageHide);
      if (activeTrackIdRef.current && accumulatedTimeRef.current >= 2) {
        saveSession(activeTrackIdRef.current, accumulatedTimeRef.current, trackDurationRef.current);
        accumulatedTimeRef.current = 0;
      }
    };
  }, []);
};

export default usePlaybackAnalytics;
