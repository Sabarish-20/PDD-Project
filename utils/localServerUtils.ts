import { Platform } from 'react-native';
import Constants from 'expo-constants';

/**
 * Resolves the developer machine host for BOTH Web and physical phones running Expo Go.
 * On Web, uses window.location.hostname.
 * On iOS/Android Expo Go, extracts the LAN IP from Constants.expoConfig.hostUri (e.g. "192.168.1.2:8081" -> "192.168.1.2").
 */
const resolveLocalHost = (): string => {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hostname) {
    return window.location.hostname;
  }
  const hostUri =
    Constants.expoConfig?.hostUri ||
    (Constants as any).manifest2?.extra?.expoGo?.debuggerHost ||
    (Constants as any).manifest?.debuggerHost;
  if (typeof hostUri === 'string' && hostUri.includes(':')) {
    return hostUri.split(':')[0];
  }
  return '127.0.0.1';
};

const DEFAULT_HOST = resolveLocalHost();

export const OLLAMA_URL = (process.env.EXPO_PUBLIC_OLLAMA_URL || `http://${DEFAULT_HOST}:11434`).replace(/\/$/, '');
export const VOICE_SERVER_URL = (process.env.EXPO_PUBLIC_VOICE_SERVER_URL || `http://${DEFAULT_HOST}:8000`).replace(/\/$/, '');

export interface LocalServerHealth {
  ok: boolean;
  ollama?: boolean;
  ollamaModels?: string[];
  whisper?: boolean;
  voiceCloning?: boolean;
  cloningEngine?: string;
  clonedVoices?: { voice_id: string; name: string }[];
}

export const checkLocalVoiceServer = async (): Promise<LocalServerHealth> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`${VOICE_SERVER_URL}/health`, { signal: controller.signal });
    if (!res.ok) return { ok: false };
    return await res.json();
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timeout);
  }
};

/**
 * Transcribes a user's voice recording via local faster-whisper server.
 */
export const transcribeLocalAudio = async (fileUri: string): Promise<string> => {
  const formData = new FormData();
  const cleanUri = fileUri.split('?')[0];
  const ext = cleanUri.split('.').pop()?.toLowerCase() || 'm4a';

  if (Platform.OS === 'web' || fileUri.startsWith('blob:')) {
    const res = await fetch(fileUri);
    const blob = await res.blob();
    const mimeExt = blob.type.includes('webm') ? 'webm' : blob.type.includes('wav') ? 'wav' : ext;
    formData.append('file', blob, `recording.${mimeExt}`);
  } else {
    formData.append('file', {
      uri: fileUri,
      name: `recording.${ext}`,
      type: `audio/${ext === 'mp3' ? 'mpeg' : ext}`,
    } as any);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch(`${VOICE_SERVER_URL}/api/transcribe`, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Transcribe failed (${response.status}): ${await response.text()}`);
    }
    const data = await response.json();
    return (data.text || '').trim();
  } finally {
    clearTimeout(timeout);
  }
};

/**
 * Registers a local zero-shot voice clone using the uploaded audio sample (24kHz mono WAV + auto Whisper transcript).
 */
export const createLocalVoiceClone = async (name: string, fileUri: string): Promise<{ voice_id: string; ref_text: string }> => {
  const formData = new FormData();
  formData.append('name', name || 'Loved One');

  const cleanUri = fileUri.split('?')[0];
  const ext = cleanUri.split('.').pop()?.toLowerCase() || 'wav';

  if (Platform.OS === 'web' || fileUri.startsWith('blob:')) {
    const res = await fetch(fileUri);
    const blob = await res.blob();
    const inferredExt = blob.type.includes('mpeg') ? 'mp3' : blob.type.includes('webm') ? 'webm' : blob.type.includes('mp4') ? 'm4a' : ext;
    formData.append('file', blob, `sample.${inferredExt}`);
  } else {
    formData.append('file', {
      uri: fileUri,
      name: `sample.${ext}`,
      type: `audio/${ext === 'mp3' ? 'mpeg' : ext}`,
    } as any);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90000);
  try {
    const response = await fetch(`${VOICE_SERVER_URL}/api/clone`, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Local voice clone failed (${response.status}): ${await response.text()}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
};

/**
 * Synthesizes speech using the locally cloned voice (f5-tts-mlx 4-bit on Apple Silicon).
 * Returns a playable audio URI (Blob URL on Web, data URI on Native).
 */
export const generateLocalClonedSpeech = async (text: string, voiceId: string): Promise<string> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120000);
  try {
    const response = await fetch(`${VOICE_SERVER_URL}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice_id: voiceId }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Local TTS failed (${response.status}): ${await response.text()}`);
    }

    const blob = await response.blob();
    if (Platform.OS === 'web') {
      return URL.createObjectURL(blob);
    }

    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } finally {
    clearTimeout(timeout);
  }
};
