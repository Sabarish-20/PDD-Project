import axios from 'axios';
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { encode } from 'base64-arraybuffer';

const ELEVENLABS_API_KEY = process.env.EXPO_PUBLIC_ELEVENLABS_API_KEY;
const API_URL = 'https://api.elevenlabs.io/v1';

/**
 * Selects a warm, expressive pre-made ElevenLabs voice ID matching the relationship.
 */
export const getDefaultVoiceId = (relationship?: string): string => {
  const relationLower = (relationship || '').toLowerCase().trim();
  const isMaleRelation = [
    'father', 'dad', 'papa', 'appa', 'grandfather', 'grandpa', 'thatha',
    'brother', 'husband', 'uncle', 'son', 'friend (male)', 'boyfriend',
  ].includes(relationLower);
  // Antoni (warm male) / Sarah (mature reassuring female)
  return isMaleRelation ? 'ErXwobaYiN019PkySvjV' : 'EXAVITQu4vr4xnSDxMaL';
};

/**
 * Ensures the voice ID sent to ElevenLabs is a real ID (ignores placeholder IDs like gb-voice-* or local-clone-*).
 */
export const resolveVoiceId = (voiceId?: string | null, relationship?: string): string => {
  if (
    !voiceId ||
    voiceId.startsWith('gb-voice-') ||
    voiceId.startsWith('local-clone-') ||
    voiceId.trim().length < 15
  ) {
    return getDefaultVoiceId(relationship);
  }
  return voiceId.trim();
};

/**
 * Creates a cloned voice on ElevenLabs using an audio file.
 * Note: Requires a paid ElevenLabs plan (Instant Voice Cloning).
 */
export const createElevenLabsVoice = async (name: string, fileUri: string): Promise<string> => {
  if (!ELEVENLABS_API_KEY) {
    throw new Error('ElevenLabs API Key is missing. Please add EXPO_PUBLIC_ELEVENLABS_API_KEY to your .env file.');
  }

  try {
    const formData = new FormData();
    formData.append('name', name);
    formData.append('description', `Cloned voice for ${name} - GriefBridge`);

    const cleanUri = fileUri.split('?')[0];
    const fileExtension = cleanUri.split('.').pop()?.toLowerCase() || 'mp3';
    const mimeType = fileExtension === 'mp3' ? 'audio/mpeg' : `audio/${fileExtension}`;

    if (Platform.OS === 'web') {
      const res = await fetch(fileUri);
      const blob = await res.blob();
      formData.append('files', blob, `sample.${fileExtension}`);
    } else {
      formData.append('files', {
        uri: fileUri,
        name: `sample.${fileExtension}`,
        type: mimeType,
      } as any);
    }

    const response = await axios.post(`${API_URL}/voices/add`, formData, {
      headers: {
        'xi-api-key': ELEVENLABS_API_KEY,
        'Content-Type': 'multipart/form-data',
      },
    });

    return response.data.voice_id;
  } catch (error: any) {
    console.error('ElevenLabs Create Voice Error:', error.response?.data || error.message);
    throw new Error(
      error.response?.data?.detail?.message ||
        'Failed to create cloned voice. Instant voice cloning requires a paid ElevenLabs plan.'
    );
  }
};

/**
 * Generates speech from text using a specific ElevenLabs voice ID.
 * Works on both iOS/Android (cached MP3 file) and Web (Blob URL).
 */
export const generateSpeech = async (text: string, voiceId: string): Promise<string> => {
  if (!ELEVENLABS_API_KEY) {
    throw new Error('ElevenLabs API Key is missing.');
  }

  try {
    const response = await axios.post(
      `${API_URL}/text-to-speech/${voiceId}`,
      {
        text,
        model_id: 'eleven_multilingual_v2',
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.75,
        },
      },
      {
        headers: {
          'xi-api-key': ELEVENLABS_API_KEY,
          'Content-Type': 'application/json',
        },
        responseType: 'arraybuffer',
        timeout: 20000,
      }
    );

    if (Platform.OS === 'web') {
      const blob = new Blob([response.data], { type: 'audio/mpeg' });
      return URL.createObjectURL(blob);
    }

    const path = `${FileSystem.cacheDirectory}elevenlabs-${Date.now()}.mp3`;
    const base64Data = encode(response.data);
    await FileSystem.writeAsStringAsync(path, base64Data, {
      encoding: 'base64',
    });

    return path;
  } catch (error: any) {
    let errorMessage = error.message;
    if (error.response?.data) {
      try {
        const uint8Array = new Uint8Array(error.response.data);
        let decodedText = '';
        for (let i = 0; i < uint8Array.length; i++) {
          decodedText += String.fromCharCode(uint8Array[i]);
        }
        console.error('ElevenLabs TTS Detailed Error Response:', decodedText);
        const errorJson = JSON.parse(decodedText);
        errorMessage = errorJson?.detail?.message || decodedText;
      } catch (decodeError) {
        console.error('Failed to decode binary ElevenLabs error:', decodeError);
      }
    }
    console.error('ElevenLabs TTS Error:', errorMessage);
    throw new Error(`Failed to generate speech: ${errorMessage}`);
  }
};
