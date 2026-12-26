import {
  AudioModule,
  AudioQuality,
  IOSOutputFormat,
  createAudioPlayer,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioPlayer,
  type AudioStatus,
  type RecordingOptions,
} from 'expo-audio';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import { withAppLockSuppressed } from './app-lock';
import { buildRelayFileName, persistLocalMedia } from './relay-folders';

export type PlaybackRate = 1 | 1.5 | 2;

export type RecordedVoiceNote = {
  uri: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationMs: number;
  sha256: string;
  waveform: number[];
};

export type VoiceRecordingPermission = {
  granted: boolean;
  status: string;
  canAskAgain: boolean;
};

export type VoicePlaybackState = {
  activeId: string | null;
  uri: string | null;
  isPlaying: boolean;
  isBuffering: boolean;
  positionMs: number;
  durationMs: number;
  rate: PlaybackRate;
  didJustFinish: boolean;
  error: string | null;
};

type ActiveRecorderSession = {
  recorder: InstanceType<typeof AudioModule.AudioRecorder>;
  startedAt: number;
  maxDurationMs: number;
  samples: number[];
  sampleTimer: ReturnType<typeof setInterval> | null;
  maxTimer: ReturnType<typeof setTimeout> | null;
  mimeType: string;
  ext: string;
  stopping: boolean;
};

const DEFAULT_MAX_DURATION_MS = 15 * 60 * 1000;
const METER_SAMPLE_INTERVAL_MS = 120;
const WAVEFORM_BAR_COUNT = 32;

const VOICE_RECORDING_OPTIONS: RecordingOptions = {
  directory: 'cache',
  isMeteringEnabled: true,
  extension: '.m4a',
  sampleRate: 44100,
  numberOfChannels: 1,
  bitRate: 64000,
  android: {
    outputFormat: 'mpeg4',
    audioEncoder: 'aac',
    extension: '.m4a',
    sampleRate: 44100,
  },
  ios: {
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.HIGH,
    extension: '.m4a',
    sampleRate: 44100,
  },
  web: {
    mimeType: 'audio/webm',
    bitsPerSecond: 64000,
  },
};

let activeRecording: ActiveRecorderSession | null = null;
let activePlayer: AudioPlayer | null = null;
let activePlayerSubscription: { remove: () => void } | null = null;
let currentRate: PlaybackRate = 1;

let playbackState: VoicePlaybackState = {
  activeId: null,
  uri: null,
  isPlaying: false,
  isBuffering: false,
  positionMs: 0,
  durationMs: 0,
  rate: 1,
  didJustFinish: false,
  error: null,
};

const playbackListeners = new Set<(state: VoicePlaybackState) => void>();

function emitPlaybackState(patch: Partial<VoicePlaybackState>): void {
  playbackState = { ...playbackState, ...patch };
  for (const listener of playbackListeners) {
    try {
      listener(playbackState);
    } catch {
      // Never let one subscriber break playback updates.
    }
  }
}

function normalizeMeteringDb(db: number | undefined): number {
  if (typeof db !== 'number' || !Number.isFinite(db)) {
    return 0.25;
  }
  // Map typical dBFS [-60, 0] to normalized amplitude [0.08, 1.0].
  const clamped = Math.max(-60, Math.min(0, db));
  return Number((0.08 + ((clamped + 60) / 60) * 0.92).toFixed(3));
}

function resampleWaveform(rawSamples: number[], targetBars = WAVEFORM_BAR_COUNT): number[] {
  if (rawSamples.length === 0) {
    return Array.from({ length: targetBars }, (_, idx) => {
      const wave = 0.28 + 0.42 * Math.abs(Math.sin((idx / targetBars) * Math.PI * 3));
      return Number(wave.toFixed(3));
    });
  }
  if (rawSamples.length <= targetBars) {
    return rawSamples.map((v) => Number(Math.max(0.08, Math.min(1, v)).toFixed(3)));
  }

  const out: number[] = [];
  const bucketSize = rawSamples.length / targetBars;
  for (let i = 0; i < targetBars; i += 1) {
    const start = Math.floor(i * bucketSize);
    const end = Math.min(rawSamples.length, Math.max(start + 1, Math.floor((i + 1) * bucketSize)));
    let peak = 0;
    for (let j = start; j < end; j += 1) {
      if (rawSamples[j]! > peak) peak = rawSamples[j]!;
    }
    out.push(Number(Math.max(0.08, Math.min(1, peak)).toFixed(3)));
  }
  return out;
}

function clearSessionTimers(session: ActiveRecorderSession): void {
  if (session.sampleTimer) {
    clearInterval(session.sampleTimer);
    session.sampleTimer = null;
  }
  if (session.maxTimer) {
    clearTimeout(session.maxTimer);
    session.maxTimer = null;
  }
}

function safeDeleteTempRecording(uri: string | null | undefined): void {
  if (!uri || Platform.OS === 'web') return;
  try {
    const file = new File(uri);
    if (file.exists) {
      file.delete();
    }
  } catch {
    // Ignore cleanup errors for cache files.
  }
}

async function resetAudioModeAfterRecording(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      shouldRouteThroughEarpiece: false,
      interruptionMode: 'mixWithOthers',
    });
  } catch {
    // Non-fatal in Expo Go / restricted audio environments.
  }
}

export async function requestVoiceRecordPermission(): Promise<VoiceRecordingPermission> {
  try {
    const existing = await getRecordingPermissionsAsync();
    if (existing.granted) {
      return {
        granted: true,
        status: existing.status,
        canAskAgain: existing.canAskAgain,
      };
    }

    const requested = await withAppLockSuppressed(() => requestRecordingPermissionsAsync());
    return {
      granted: requested.granted,
      status: requested.status,
      canAskAgain: requested.canAskAgain,
    };
  } catch {
    return {
      granted: false,
      status: 'unavailable',
      canAskAgain: false,
    };
  }
}

export function isVoiceRecording(): boolean {
  return activeRecording !== null && !activeRecording.stopping;
}

export async function startVoiceRecording(options: {
  maxDurationMs?: number;
  onSample?: (level: number, durationMs: number) => void;
} = {}): Promise<{ ok: true } | { ok: false; error: string }> {
  if (activeRecording) {
    await cancelVoiceRecording();
  }

  // Never record while playing back another voice note.
  stopVoicePlayback();

  const perm = await requestVoiceRecordPermission();
  if (!perm.granted) {
    return {
      ok: false,
      error: perm.canAskAgain
        ? 'Microphone permission is required to record voice notes.'
        : 'Microphone access is disabled. Enable it in device settings.',
    };
  }

  try {
    if (Platform.OS !== 'web') {
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
        interruptionMode: 'doNotMix',
      });
    }

    // Bind via local reference so eslint import/namespace does not misclassify the NativeModule instance.
    const nativeAudio = AudioModule;
    const recorder = new nativeAudio.AudioRecorder(VOICE_RECORDING_OPTIONS);
    await recorder.prepareToRecordAsync(VOICE_RECORDING_OPTIONS);
    recorder.record();

    const maxDurationMs = options.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;
    const isWeb = Platform.OS === 'web';
    const session: ActiveRecorderSession = {
      recorder,
      startedAt: Date.now(),
      maxDurationMs,
      samples: [],
      sampleTimer: null,
      maxTimer: null,
      mimeType: isWeb ? 'audio/webm' : 'audio/mp4',
      ext: isWeb ? '.webm' : '.m4a',
      stopping: false,
    };

    session.sampleTimer = setInterval(() => {
      if (!activeRecording || activeRecording !== session || session.stopping) return;
      try {
        const status = recorder.getStatus();
        const elapsed =
          status.durationMillis && status.durationMillis > 0
            ? status.durationMillis
            : Date.now() - session.startedAt;
        const level = normalizeMeteringDb(status.metering);
        session.samples.push(level);
        if (session.samples.length > 2400) {
          session.samples.shift();
        }
        options.onSample?.(level, elapsed);
      } catch {
        // Ignore transient status polling error on Expo Go / Web.
      }
    }, METER_SAMPLE_INTERVAL_MS);

    session.maxTimer = setTimeout(() => {
      if (activeRecording === session && !session.stopping) {
        void stopVoiceRecording();
      }
    }, maxDurationMs);

    activeRecording = session;
    return { ok: true };
  } catch (err) {
    await resetAudioModeAfterRecording();
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Could not start voice recording on this device.',
    };
  }
}

export async function stopVoiceRecording(): Promise<RecordedVoiceNote | null> {
  const session = activeRecording;
  if (!session || session.stopping) return null;
  session.stopping = true;
  clearSessionTimers(session);

  let tempUri: string | null = null;
  let durationMs = Math.max(0, Date.now() - session.startedAt);

  try {
    try {
      const preStatus = session.recorder.getStatus();
      if (preStatus.durationMillis && preStatus.durationMillis > 0) {
        durationMs = preStatus.durationMillis;
      }
      if (preStatus.url) {
        tempUri = preStatus.url;
      }
    } catch {
      // Fall back to elapsed timer & recorder.uri.
    }

    await session.recorder.stop();
    tempUri = session.recorder.uri || tempUri;
  } catch {
    activeRecording = null;
    await resetAudioModeAfterRecording();
    safeDeleteTempRecording(tempUri);
    return null;
  }

  activeRecording = null;
  await resetAudioModeAfterRecording();

  if (!tempUri) {
    return null;
  }

  // Discard accidental ultra-short taps below 250ms.
  if (durationMs < 250) {
    safeDeleteTempRecording(tempUri);
    return null;
  }

  try {
    const persisted = await persistLocalMedia(tempUri, 'voice', {
      direction: 'outgoing',
      fileName: buildRelayFileName('voice', session.ext),
      mimeType: session.mimeType,
    });

    if (tempUri !== persisted.uri) {
      safeDeleteTempRecording(tempUri);
    }

    return {
      uri: persisted.uri,
      fileName: persisted.fileName,
      mimeType: persisted.mimeType,
      sizeBytes: persisted.sizeBytes,
      durationMs: Math.round(durationMs),
      sha256: persisted.sha256,
      waveform: resampleWaveform(session.samples, WAVEFORM_BAR_COUNT),
    };
  } catch (err) {
    safeDeleteTempRecording(tempUri);
    throw err;
  }
}

export async function cancelVoiceRecording(): Promise<void> {
  const session = activeRecording;
  if (!session) return;
  session.stopping = true;
  activeRecording = null;
  clearSessionTimers(session);

  let tempUri: string | null = session.recorder.uri;
  try {
    await session.recorder.stop();
    tempUri = session.recorder.uri || tempUri;
  } catch {
    // Ignore stop errors when cancelling.
  }
  await resetAudioModeAfterRecording();
  safeDeleteTempRecording(tempUri);
}

function disposeActivePlayer(): void {
  if (activePlayerSubscription) {
    try {
      activePlayerSubscription.remove();
    } catch {
      // Ignore cleanup errors.
    }
    activePlayerSubscription = null;
  }
  if (activePlayer) {
    try {
      activePlayer.pause();
    } catch {
      // Ignore pause errors on disposed players.
    }
    try {
      activePlayer.remove();
    } catch {
      // Ignore remove errors on disposed players.
    }
    activePlayer = null;
  }
}

function handlePlayerStatus(id: string, status: AudioStatus): void {
  if (playbackState.activeId !== id) return;
  const durationMs =
    typeof status.duration === 'number' && Number.isFinite(status.duration)
      ? Math.max(0, Math.round(status.duration * 1000))
      : playbackState.durationMs;
  const positionMs =
    typeof status.currentTime === 'number' && Number.isFinite(status.currentTime)
      ? Math.max(0, Math.round(status.currentTime * 1000))
      : playbackState.positionMs;

  emitPlaybackState({
    isPlaying: status.playing,
    isBuffering: status.isBuffering,
    positionMs: status.didJustFinish ? 0 : positionMs,
    durationMs,
    didJustFinish: status.didJustFinish,
    error: status.error || null,
  });
}

export async function playVoiceNote(
  id: string,
  uri: string,
  options: { rate?: PlaybackRate; startPositionMs?: number } = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!id || !uri) {
    return { ok: false, error: 'Voice note source is missing.' };
  }

  const desiredRate: PlaybackRate = options.rate ?? currentRate;
  currentRate = desiredRate;

  try {
    // Resume the already loaded note cleanly if it matches id + uri.
    if (
      activePlayer &&
      playbackState.activeId === id &&
      playbackState.uri === uri
    ) {
      if (typeof options.startPositionMs === 'number') {
        await activePlayer.seekTo(Math.max(0, options.startPositionMs / 1000));
      } else if (playbackState.didJustFinish) {
        await activePlayer.seekTo(0);
      }
      activePlayer.setPlaybackRate(desiredRate, 'medium');
      activePlayer.play();
      emitPlaybackState({
        isPlaying: true,
        rate: desiredRate,
        didJustFinish: false,
        error: null,
      });
      return { ok: true };
    }

    // Stop any recording before playback.
    if (activeRecording) {
      await cancelVoiceRecording();
    }

    disposeActivePlayer();

    if (Platform.OS !== 'web') {
      try {
        await setAudioModeAsync({
          allowsRecording: false,
          playsInSilentMode: true,
          shouldPlayInBackground: false,
          shouldRouteThroughEarpiece: false,
          interruptionMode: 'doNotMix',
        });
      } catch {
        // Non-fatal in Expo Go / restricted runtimes.
      }
    }

    const player = createAudioPlayer(
      { uri },
      { updateInterval: 100, keepAudioSessionActive: false }
    );
    activePlayer = player;

    emitPlaybackState({
      activeId: id,
      uri,
      isPlaying: false,
      isBuffering: true,
      positionMs: options.startPositionMs ?? 0,
      durationMs: 0,
      rate: desiredRate,
      didJustFinish: false,
      error: null,
    });

    activePlayerSubscription = player.addListener('playbackStatusUpdate', (status) => {
      handlePlayerStatus(id, status);
    });

    if (typeof options.startPositionMs === 'number' && options.startPositionMs > 0) {
      await player.seekTo(options.startPositionMs / 1000);
    }
    try {
      player.setPlaybackRate(desiredRate, 'medium');
    } catch {
      // Some web codecs ignore pitch correction hints.
      player.playbackRate = desiredRate;
    }
    player.play();

    emitPlaybackState({ isPlaying: true, isBuffering: false });
    return { ok: true };
  } catch (err) {
    disposeActivePlayer();
    const message =
      err instanceof Error ? err.message : 'Unable to play this voice note.';
    emitPlaybackState({
      activeId: null,
      uri: null,
      isPlaying: false,
      isBuffering: false,
      error: message,
    });
    return { ok: false, error: message };
  }
}

export function pauseVoiceNote(id?: string): void {
  if (id && playbackState.activeId !== id) return;
  if (!activePlayer) return;
  try {
    activePlayer.pause();
  } catch {
    // Ignore pause errors.
  }
  emitPlaybackState({ isPlaying: false });
}

export function stopVoicePlayback(): void {
  disposeActivePlayer();
  emitPlaybackState({
    activeId: null,
    uri: null,
    isPlaying: false,
    isBuffering: false,
    positionMs: 0,
    durationMs: 0,
    didJustFinish: false,
    error: null,
  });
}

export async function seekVoiceNote(id: string, positionMs: number): Promise<void> {
  if (!activePlayer || playbackState.activeId !== id) return;
  const clampedMs = Math.max(
    0,
    playbackState.durationMs > 0 ? Math.min(playbackState.durationMs, positionMs) : positionMs
  );
  try {
    await activePlayer.seekTo(clampedMs / 1000);
    emitPlaybackState({ positionMs: Math.round(clampedMs), didJustFinish: false });
  } catch {
    // Ignore seek failure if source is still loading.
  }
}

export function setPlaybackRate(rate: PlaybackRate): void {
  currentRate = rate;
  if (activePlayer) {
    try {
      activePlayer.setPlaybackRate(rate, 'medium');
    } catch {
      activePlayer.playbackRate = rate;
    }
  }
  emitPlaybackState({ rate });
}

export function getVoicePlaybackState(): VoicePlaybackState {
  return playbackState;
}

export function subscribeVoicePlayback(
  listener: (state: VoicePlaybackState) => void
): () => void {
  playbackListeners.add(listener);
  listener(playbackState);
  return () => {
    playbackListeners.delete(listener);
  };
}
