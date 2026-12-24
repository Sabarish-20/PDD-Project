import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TextInput, TouchableOpacity, ScrollView, KeyboardAvoidingView, Platform, Image } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import Animated, { useSharedValue, useAnimatedStyle, withRepeat, withTiming, withSequence, SharedValue } from 'react-native-reanimated';
import { Audio } from 'expo-av';
import * as Speech from 'expo-speech';
import { useStore } from '../../store/useStore';
import { generateAIResponse, Message } from '../../utils/aiUtils';
import { generateSpeech, resolveVoiceId } from '../../utils/elevenLabsUtils';
import { generateLocalClonedSpeech } from '../../utils/localServerUtils';

const TypingIndicator = () => {
  const dot1 = useSharedValue(0);
  const dot2 = useSharedValue(0);
  const dot3 = useSharedValue(0);

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const animateDot = (dot: SharedValue<number>, delay: number) => {
      const t = setTimeout(() => {
        dot.value = withRepeat(
          withSequence(withTiming(-5, { duration: 300 }), withTiming(0, { duration: 300 })),
          -1,
          true
        );
      }, delay);
      timers.push(t);
    };

    animateDot(dot1, 0);
    animateDot(dot2, 150);
    animateDot(dot3, 300);
    return () => timers.forEach(clearTimeout);
  }, []);

  const style1 = useAnimatedStyle(() => ({ transform: [{ translateY: dot1.value }] }));
  const style2 = useAnimatedStyle(() => ({ transform: [{ translateY: dot2.value }] }));
  const style3 = useAnimatedStyle(() => ({ transform: [{ translateY: dot3.value }] }));

  return (
    <View className="flex-row items-center p-2">
      <Animated.View className="w-2 h-2 bg-pink-400 rounded-full" style={style1} />
      <Animated.View className="w-2 h-2 bg-pink-400 rounded-full ml-1" style={style2} />
      <Animated.View className="w-2 h-2 bg-pink-400 rounded-full ml-1" style={style3} />
    </View>
  );
};

export default function ChatScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { profile, memories } = useStore();
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputText, setInputText] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [isPlaying, setIsPlaying] = useState<number | null>(null);
  const [isLoadingAudio, setIsLoadingAudio] = useState<number | null>(null);

  const starters = [
    'What would you say about today?',
    'Tell me a story',
    'What advice do you have?',
  ];

  const soundRef = useRef<Audio.Sound | null>(null);
  const webAudioRef = useRef<HTMLAudioElement | null>(null);
  const scrollViewRef = useRef<ScrollView | null>(null);

  const stopPlayback = async () => {
    try {
      Speech.stop();
    } catch {}
    if (webAudioRef.current) {
      try {
        webAudioRef.current.onended = null;
        webAudioRef.current.onerror = null;
        webAudioRef.current.pause();
        webAudioRef.current.removeAttribute('src');
      } catch {}
      webAudioRef.current = null;
    }
    if (soundRef.current) {
      await soundRef.current.stopAsync().catch(() => {});
      await soundRef.current.unloadAsync().catch(() => {});
      soundRef.current = null;
    }
    setIsPlaying(null);
    setIsLoadingAudio(null);
  };

  useEffect(() => {
    return () => {
      try {
        Speech.stop();
      } catch {}
      if (webAudioRef.current) {
        try {
          webAudioRef.current.onended = null;
          webAudioRef.current.onerror = null;
          webAudioRef.current.pause();
          webAudioRef.current.removeAttribute('src');
        } catch {}
        webAudioRef.current = null;
      }
      if (soundRef.current) {
        soundRef.current.unloadAsync().catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }, 100);
    return () => clearTimeout(t);
  }, [messages, isTyping]);

  const handleSend = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isTyping) return;

    const historySnapshot = [...messages];
    const newMsg: Message = { content: trimmed, role: 'user' };
    setMessages((prev) => [...prev, newMsg]);
    setInputText('');
    setIsTyping(true);

    try {
      const aiResponseText = await generateAIResponse(profile, memories, historySnapshot, trimmed);
      setIsTyping(false);
      setMessages((prev) => [...prev, { content: aiResponseText, role: 'assistant' }]);
    } catch (error) {
      console.error('Failed to fetch AI response:', error);
      setIsTyping(false);
      setMessages((prev) => [
        ...prev,
        { content: "I'm having trouble connecting right now. Can we talk in a moment?", role: 'assistant' },
      ]);
    }
  };

  const playAudioUri = async (audioUri: string, index: number, unlockedAudio?: HTMLAudioElement | null) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.Audio !== 'undefined') {
      const audio = unlockedAudio || new window.Audio();
      audio.src = audioUri;
      webAudioRef.current = audio;
      setIsLoadingAudio(null);
      setIsPlaying(index);
      audio.onended = () => {
        setIsPlaying(null);
        if (webAudioRef.current === audio) webAudioRef.current = null;
      };
      audio.onerror = (e) => {
        console.error('Web audio playback error:', e);
        setIsPlaying(null);
        if (webAudioRef.current === audio) webAudioRef.current = null;
      };
      await audio.play();
      return;
    }

    const { sound } = await Audio.Sound.createAsync({ uri: audioUri });
    soundRef.current = sound;
    setIsLoadingAudio(null);
    setIsPlaying(index);
    await sound.playAsync();

    sound.setOnPlaybackStatusUpdate((status) => {
      if (status.isLoaded && status.didJustFinish) {
        setIsPlaying(null);
        sound.unloadAsync().catch(() => {});
        if (soundRef.current === sound) {
          soundRef.current = null;
        }
      }
    });
  };

  const playMessage = async (text: string, index: number) => {
    if (isPlaying === index || isLoadingAudio === index) {
      await stopPlayback();
      return;
    }

    await stopPlayback();
    setIsLoadingAudio(index);

    // Unlock a Web Audio element synchronously during the user gesture so delayed TTS responses still play
    let preUnlockedAudio: HTMLAudioElement | null = null;
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.Audio !== 'undefined') {
      preUnlockedAudio = new window.Audio();
      preUnlockedAudio.play().catch(() => {});
    }

    await Audio.setAudioModeAsync({
      allowsRecordingIOS: false,
      playsInSilentModeIOS: true,
    }).catch(() => {});

    // 1. Try local zero-shot cloned voice (f5-tts-mlx) if configured
    if (profile?.voiceId?.startsWith('local-clone-')) {
      try {
        const localUri = await generateLocalClonedSpeech(text, profile.voiceId);
        await playAudioUri(localUri, index, preUnlockedAudio);
        return;
      } catch (cloneErr: any) {
        console.warn('Local cloned TTS failed, falling back to ElevenLabs:', cloneErr?.message || cloneErr);
      }
    }

    // 2. Try ElevenLabs TTS (real verified voice IDs)
    try {
      const activeVoiceId = resolveVoiceId(profile?.voiceId, profile?.relationship);
      const audioUri = await generateSpeech(text, activeVoiceId);
      await playAudioUri(audioUri, index, preUnlockedAudio);
      return;
    } catch (error: any) {
      console.warn('ElevenLabs TTS failed in chat, using device speech fallback:', error?.message || error);
    }

    // 3. Offline device speech fallback
    setIsLoadingAudio(null);
    setIsPlaying(index);
    try {
      Speech.speak(text, {
        language: 'en-US',
        rate: 0.92,
        pitch: 0.98,
        onDone: () => setIsPlaying(null),
        onStopped: () => setIsPlaying(null),
        onError: () => setIsPlaying(null),
      });
    } catch {
      setIsPlaying(null);
    }
  };

  const firstName = profile?.name ? profile.name.split(' ')[0] : 'Loved One';
  const hasLocalClone = !!profile?.voiceId?.startsWith('local-clone-');

  return (
    <SafeAreaView className="flex-1 bg-slate-50 dark:bg-slate-950" edges={['top']}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        className="flex-1"
        keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
      >
        {/* Header */}
        <View className="flex-row items-center px-6 py-4 bg-white dark:bg-slate-900 shadow-sm border-b border-gray-100 dark:border-slate-800 z-10">
          <TouchableOpacity
            onPress={() => {
              stopPlayback();
              if (router.canGoBack()) router.back();
              else router.replace('/(tabs)/');
            }}
            className="mr-4 -ml-2 p-2"
          >
            <MaterialCommunityIcons name="arrow-left" size={24} color="#7C5CBF" />
          </TouchableOpacity>
          <View className="w-10 h-10 rounded-full bg-purple-100 dark:bg-slate-800 items-center justify-center mr-3 overflow-hidden">
            {profile?.avatar ? (
              <Image source={{ uri: profile.avatar }} className="w-full h-full" />
            ) : (
              <MaterialCommunityIcons name="account" size={24} color="#7C5CBF" />
            )}
          </View>
          <View className="flex-1">
            <Text className="text-lg text-purple-600 dark:text-purple-300" style={{ fontFamily: 'Lora_700Bold' }}>
              {firstName}
            </Text>
            <View className="flex-row items-center">
              <View className="w-2 h-2 rounded-full bg-emerald-400 mr-1.5" />
              <Text className="text-xs text-gray-500 dark:text-gray-400" style={{ fontFamily: 'Inter_500Medium' }}>
                {hasLocalClone ? 'Local AI • Cloned Voice' : 'Local AI • Memory Mode'}
              </Text>
            </View>
          </View>
          <TouchableOpacity
            onPress={() => router.navigate('/(tabs)/voice')}
            className="w-10 h-10 rounded-full bg-purple-50 dark:bg-slate-800 items-center justify-center"
          >
            <MaterialCommunityIcons name="microphone" size={20} color="#7C5CBF" />
          </TouchableOpacity>
        </View>

        {/* Chat Area */}
        <ScrollView
          ref={scrollViewRef}
          className="flex-1 px-4 pt-4"
          contentContainerStyle={{ paddingBottom: 24 }}
        >
          {messages.length === 0 ? (
            <View className="flex-1 justify-center items-center mt-20">
              <MaterialCommunityIcons name="message-text-outline" size={48} color="#f472b6" style={{ opacity: 0.5, marginBottom: 16 }} />
              <Text className="text-gray-500 dark:text-gray-400 mb-6 text-center px-6" style={{ fontFamily: 'Inter_400Regular' }}>
                Start a conversation with {firstName}'s memory persona.
              </Text>
              <View className="w-full flex-row flex-wrap justify-center gap-2">
                {starters.map((starter, index) => (
                  <TouchableOpacity
                    key={index}
                    onPress={() => handleSend(starter)}
                    className="bg-white dark:bg-slate-900 border border-purple-100 dark:border-slate-800 rounded-full px-4 py-2 mb-2 shadow-sm"
                  >
                    <Text className="text-purple-600 dark:text-purple-300 text-sm" style={{ fontFamily: 'Inter_500Medium' }}>
                      {starter}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          ) : (
            <View className="flex-1">
              {messages.map((msg, idx) => (
                <View key={idx.toString()} className={`mb-4 max-w-[82%] ${msg.role === 'user' ? 'self-end' : 'self-start'}`}>
                  {msg.role === 'assistant' && (
                    <Text className="text-xs text-gray-500 dark:text-gray-400 mb-1 ml-1" style={{ fontFamily: 'Inter_500Medium' }}>
                      {firstName}
                    </Text>
                  )}
                  <View
                    className={`p-4 rounded-2xl ${
                      msg.role === 'user'
                        ? 'bg-purple-600 rounded-tr-sm'
                        : 'bg-white dark:bg-slate-900 rounded-tl-sm shadow-sm border border-gray-100 dark:border-slate-800'
                    }`}
                  >
                    <Text
                      className={`text-base ${msg.role === 'user' ? 'text-white' : 'text-[#2D2D2D] dark:text-gray-200'}`}
                      style={{ fontFamily: 'Inter_400Regular' }}
                    >
                      {msg.content}
                    </Text>
                    {msg.role === 'assistant' && (
                      <TouchableOpacity
                        onPress={() => playMessage(msg.content, idx)}
                        className="mt-2 flex-row items-center self-end bg-purple-50 dark:bg-slate-800 px-2.5 py-1 rounded-full"
                      >
                        <MaterialCommunityIcons
                          name={
                            isLoadingAudio === idx
                              ? 'loading'
                              : isPlaying === idx
                              ? 'stop-circle-outline'
                              : 'volume-high'
                          }
                          size={16}
                          color="#7C5CBF"
                        />
                        <Text className="text-xs text-purple-600 dark:text-purple-300 ml-1" style={{ fontFamily: 'Inter_500Medium' }}>
                          {isLoadingAudio === idx ? 'Generating...' : isPlaying === idx ? 'Stop' : hasLocalClone ? 'Listen (Clone)' : 'Listen'}
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              ))}

              {isTyping && (
                <View className="self-start mb-4 max-w-[80%]">
                  <Text className="text-xs text-gray-500 dark:text-gray-400 mb-1 ml-1" style={{ fontFamily: 'Inter_500Medium' }}>
                    {firstName}
                  </Text>
                  <View className="bg-white dark:bg-slate-900 p-3 rounded-2xl rounded-tl-sm shadow-sm border border-gray-100 dark:border-slate-800 w-16">
                    <TypingIndicator />
                  </View>
                </View>
              )}
            </View>
          )}
        </ScrollView>

        {/* Input Area */}
        <View
          className="px-4 pt-3 bg-white dark:bg-slate-900 border-t border-gray-100 dark:border-slate-800"
          style={{ paddingBottom: Math.max(insets.bottom, 12) }}
        >
          <View className="flex-row items-center">
            <TextInput
              value={inputText}
              onChangeText={setInputText}
              placeholder={`Message ${firstName}...`}
              placeholderTextColor="#9CA3AF"
              returnKeyType="send"
              onSubmitEditing={() => handleSend(inputText)}
              className="flex-1 bg-slate-50 dark:bg-slate-950 border border-purple-100 dark:border-slate-800 rounded-full px-5 py-3 text-base mr-2 text-slate-800 dark:text-gray-200"
              style={{ fontFamily: 'Inter_400Regular' }}
            />
            <TouchableOpacity
              onPress={() => handleSend(inputText)}
              disabled={!inputText.trim() || isTyping}
              className={`w-12 h-12 rounded-full items-center justify-center shadow-sm ${
                !inputText.trim() || isTyping ? 'bg-purple-300' : 'bg-purple-600'
              }`}
            >
              <MaterialCommunityIcons name="send" size={20} color="#FFF" />
            </TouchableOpacity>
          </View>
          <Text className="text-center text-[10px] text-gray-500 mt-2" style={{ fontFamily: 'Inter_400Regular' }}>
            Responses inspired by {firstName}'s memories • Powered by local AI
          </Text>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
