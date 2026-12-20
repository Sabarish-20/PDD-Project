import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, ScrollView, Animated, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Audio } from 'expo-av';
import * as Speech from 'expo-speech';
import * as FileSystem from 'expo-file-system/legacy';
import { useStore } from '../../store/useStore';
import { generateAIResponse, generateAIVoiceResponse } from '../../utils/aiUtils';
import { generateSpeech, getDefaultVoiceId } from '../../utils/elevenLabsUtils';

const readAudioAsBase64 = async (uri: string): Promise<{ base64: string; mimeType: string }> => {
  if (Platform.OS === 'web' || uri.startsWith('blob:')) {
    const res = await fetch(uri);
    const blob = await res.blob();
    const mimeType = blob.type || 'audio/webm';
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = String(reader.result || '');
        const commaIdx = result.indexOf(',');
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    return { base64, mimeType };
  }

  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: 'base64' });
  const ext = uri.split('?')[0].split('.').pop()?.toLowerCase() || 'm4a';
  const mimeType =
    ext === 'mp4' ? 'audio/mp4' : ext === 'caf' ? 'audio/x-caf' : ext === 'wav' ? 'audio/wav' : 'audio/m4a';
  return { base64, mimeType };
};

export default function VoiceScreen() {
  const router = useRouter();
  const profile = useStore((state) => state.profile);
  const memories = useStore((state) => state.memories);
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const [voiceSource, setVoiceSource] = useState<'elevenlabs' | 'device' | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const recordingRef = useRef<Audio.Recording | null>(null);
  const activeSoundRef = useRef<Audio.Sound | null>(null);
  const isStartingRef = useRef(false);

  const stopPlayback = async () => {
    try {
      Speech.stop();
    } catch {}
    if (activeSoundRef.current) {
      await activeSoundRef.current.stopAsync().catch(() => {});
      await activeSoundRef.current.unloadAsync().catch(() => {});
      activeSoundRef.current = null;
    }
    setIsSpeaking(false);
  };

  useEffect(() => {
    return () => {
      try {
        Speech.stop();
      } catch {}
      if (recordingRef.current) {
        recordingRef.current.stopAndUnloadAsync().catch(() => {});
      }
      if (activeSoundRef.current) {
        activeSoundRef.current.unloadAsync().catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    if (isRecording) {
      loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1.25, duration: 750, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1, duration: 750, useNativeDriver: true }),
        ])
      );
      loop.start();
    } else {
      pulseAnim.setValue(1);
    }
    return () => {
      loop?.stop();
    };
  }, [isRecording, pulseAnim]);

  const speakResponse = async (text: string) => {
    await stopPlayback();
    setIsSpeaking(true);
    setStatusError(null);

    try {
      // Ensure playback routes to main loudspeaker on iOS (not earpiece)
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
      }).catch(() => {});

      const activeVoiceId = profile?.voiceId || getDefaultVoiceId(profile?.relationship);
      const audioUri = await generateSpeech(text, activeVoiceId);

      const { sound } = await Audio.Sound.createAsync({ uri: audioUri }, { shouldPlay: true });
      activeSoundRef.current = sound;
      setVoiceSource('elevenlabs');

      sound.setOnPlaybackStatusUpdate((status) => {
        if (status.isLoaded && status.didJustFinish) {
          setIsSpeaking(false);
          sound.unloadAsync().catch(() => {});
          if (activeSoundRef.current === sound) {
            activeSoundRef.current = null;
          }
        }
      });
    } catch (elError: any) {
      console.warn('ElevenLabs playback unavailable, falling back to device speech:', elError?.message || elError);
      setVoiceSource('device');
      try {
        Speech.speak(text, {
          language: 'en-US',
          rate: 0.92,
          pitch: 0.98,
          onDone: () => setIsSpeaking(false),
          onStopped: () => setIsSpeaking(false),
          onError: () => setIsSpeaking(false),
        });
      } catch (speechErr) {
        console.error('Device speech fallback failed:', speechErr);
        setIsSpeaking(false);
        setStatusError('Audio playback could not start on this device.');
      }
    }
  };

  async function startRecording() {
    if (isStartingRef.current || recordingRef.current || isProcessing) return;
    isStartingRef.current = true;
    setStatusError(null);

    try {
      await stopPlayback();
      const permission = await Audio.requestPermissionsAsync();
      if (permission.status !== 'granted') {
        setStatusError('Microphone permission is required to speak.');
        return;
      }

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
      });

      const { recording: newRecording } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY
      );

      recordingRef.current = newRecording;
      setIsRecording(true);
    } catch (err: any) {
      console.error('Failed to start recording', err);
      setStatusError('Could not access microphone. Please check browser/device permissions.');
    } finally {
      isStartingRef.current = false;
    }
  }

  async function stopRecordingAndReply() {
    const activeRecording = recordingRef.current;
    if (!activeRecording) return;

    recordingRef.current = null;
    setIsRecording(false);
    setIsProcessing(true);

    try {
      await activeRecording.stopAndUnloadAsync();
      const uri = activeRecording.getURI();

      // Switch back to playback audio mode immediately
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
      }).catch(() => {});

      let response = "I'm here for you, and I'm listening.";
      if (uri) {
        try {
          const { base64, mimeType } = await readAudioAsBase64(uri);
          response = await generateAIVoiceResponse(profile, memories, base64, mimeType);
        } catch (readError) {
          console.error('Failed to read audio or generate multimodal response:', readError);
          response = await generateAIResponse(
            profile,
            memories,
            [],
            'The user sent a comforting voice note and wants to hear your voice.'
          );
        }
      } else {
        response = await generateAIResponse(
          profile,
          memories,
          [],
          'The user sent a comforting voice note and wants to hear your voice.'
        );
      }

      setAiMessage(response);
      setIsProcessing(false);
      await speakResponse(response);
    } catch (error) {
      console.error('Failed to stop recording', error);
      setStatusError('Something went wrong processing your voice message.');
      setIsProcessing(false);
    }
  }

  const handleMicPress = () => {
    if (isProcessing) return;
    if (isRecording) {
      stopRecordingAndReply();
    } else {
      startRecording();
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-slate-50 dark:bg-slate-950">
      <View className="flex-row items-center justify-between px-6 py-4 bg-white dark:bg-slate-900 border-b border-gray-100 dark:border-slate-800 shadow-sm">
        <TouchableOpacity
          onPress={() => {
            stopPlayback();
            router.back();
          }}
          className="p-2 -ml-2"
        >
          <MaterialCommunityIcons name="close" size={24} color="#7C5CBF" />
        </TouchableOpacity>
        <Text className="text-lg text-purple-600 dark:text-purple-300" style={{ fontFamily: 'Lora_700Bold' }}>
          Voice Memory
        </Text>
        <View className="w-8" />
      </View>

      <ScrollView className="flex-1 px-6 py-10" contentContainerStyle={{ alignItems: 'center', paddingBottom: 60 }}>
        <Text className="text-2xl text-center text-slate-800 dark:text-white mb-2" style={{ fontFamily: 'Lora_700Bold' }}>
          Speak with {profile?.name || 'them'}
        </Text>
        <Text className="text-gray-500 dark:text-gray-400 text-center mb-16 px-4" style={{ fontFamily: 'Inter_400Regular' }}>
          Tap the microphone to start speaking, then tap again to send. Your words reach their digital memory.
        </Text>

        <View className="items-center justify-center">
          {isRecording && (
            <Animated.View
              style={{ transform: [{ scale: pulseAnim }] }}
              className="absolute w-40 h-40 bg-purple-200 dark:bg-purple-900 rounded-full opacity-50"
            />
          )}
          <TouchableOpacity
            onPress={handleMicPress}
            disabled={isProcessing}
            activeOpacity={0.85}
            className={`w-32 h-32 rounded-full items-center justify-center shadow-lg ${
              isRecording ? 'bg-red-500' : isProcessing ? 'bg-purple-400' : 'bg-purple-600'
            }`}
          >
            <MaterialCommunityIcons
              name={isRecording ? 'stop' : isProcessing ? 'loading' : 'microphone'}
              size={48}
              color="#FFF"
            />
          </TouchableOpacity>
        </View>

        <Text className="mt-8 text-gray-500 dark:text-gray-400 font-bold tracking-widest text-xs">
          {isRecording
            ? 'LISTENING... TAP TO SEND'
            : isProcessing
            ? 'THINKING...'
            : isSpeaking
            ? 'SPEAKING...'
            : 'TAP TO SPEAK'}
        </Text>

        {statusError && (
          <View className="mt-6 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-4 py-3 rounded-2xl w-full">
            <Text className="text-red-600 dark:text-red-300 text-xs text-center" style={{ fontFamily: 'Inter_500Medium' }}>
              {statusError}
            </Text>
          </View>
        )}

        {aiMessage && (
          <View className="mt-10 bg-white dark:bg-slate-900 p-6 rounded-3xl shadow-sm border border-purple-100 dark:border-slate-800 w-full">
            <View className="flex-row items-center justify-between mb-3">
              <View className="flex-row items-center">
                <View className="w-8 h-8 rounded-full bg-purple-100 dark:bg-purple-900 items-center justify-center mr-2">
                  <MaterialCommunityIcons name="account" size={16} color="#7C5CBF" />
                </View>
                <View>
                  <Text className="text-purple-600 dark:text-purple-300 font-bold">{profile?.name || 'Them'}</Text>
                  {voiceSource && (
                    <Text className="text-[10px] text-gray-400">
                      {voiceSource === 'elevenlabs' ? 'ElevenLabs Voice' : 'Device Voice Fallback'}
                    </Text>
                  )}
                </View>
              </View>
              <TouchableOpacity
                onPress={() => (isSpeaking ? stopPlayback() : speakResponse(aiMessage))}
                className="flex-row items-center bg-purple-50 dark:bg-slate-800 px-3 py-1.5 rounded-full"
              >
                <MaterialCommunityIcons
                  name={isSpeaking ? 'stop' : 'volume-high'}
                  size={16}
                  color="#7C5CBF"
                />
                <Text className="text-xs text-purple-600 dark:text-purple-300 ml-1 font-semibold">
                  {isSpeaking ? 'Stop' : 'Replay'}
                </Text>
              </TouchableOpacity>
            </View>
            <Text className="text-gray-700 dark:text-gray-300 leading-6 italic" style={{ fontFamily: 'Inter_400Regular' }}>
              "{aiMessage}"
            </Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
