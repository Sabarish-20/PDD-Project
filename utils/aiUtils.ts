import { Platform } from 'react-native';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { Profile, Memory } from '../store/useStore';
import { OLLAMA_URL, VOICE_SERVER_URL } from './localServerUtils';

const GEMINI_API_KEY = process.env.EXPO_PUBLIC_GEMINI_API_KEY || '';
const genAI = GEMINI_API_KEY ? new GoogleGenerativeAI(GEMINI_API_KEY) : null;

export interface Message {
  role: 'user' | 'assistant';
  content: string;
}

export type AIProviderUsed = 'local-ollama' | 'gemini' | 'fallback';

// Ordered from best quality-for-speed on Apple M2 8GB RAM
const LOCAL_OLLAMA_MODELS = [
  process.env.EXPO_PUBLIC_OLLAMA_MODEL || 'qwen2.5:3b',
  'qwen2.5:1.5b',
  'phi3:mini',
];

const GEMINI_MODEL_CANDIDATES = [
  'gemini-flash-latest',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
];

const formatMemoryForPrompt = (m: Memory): string => {
  if (m.type === 'text') {
    return `- Story "${m.title}": ${m.content} (${m.emotion}, ${m.date})`;
  }
  const typeLabel =
    m.type === 'photo' ? 'Photo memory' : m.type === 'audio' ? 'Voice note memory' : 'Video memory';
  return `- ${typeLabel} "${m.title}" (emotion: ${m.emotion}, date: ${m.date})`;
};

export const buildSystemPrompt = (profile: Profile | null, memories: Memory[]): string => {
  const name = profile?.name || 'your loved one';
  const relationship = profile?.relationship || 'Loved One';
  const phrases = profile?.phrases?.filter(Boolean).join(', ') || '';

  let personalityTraitsStr = 'Warm, Wise';
  let personalityDesc = '';
  let speakingStyle = '';
  let specialAdvice = '';
  let coreMemory = '';

  if (profile?.traits) {
    if (Array.isArray(profile.traits)) {
      personalityTraitsStr = profile.traits.join(', ');
    } else if (typeof profile.traits === 'object' && profile.traits !== null) {
      const selected = Array.isArray(profile.traits.selected) ? profile.traits.selected : [];
      personalityTraitsStr = selected.join(', ') || 'Warm, Wise';
      personalityDesc = profile.traits.personalityDesc || '';
      speakingStyle = profile.traits.speakingStyle || '';
      specialAdvice = profile.traits.specialAdvice || '';
      coreMemory = profile.traits.coreMemory || '';
    }
  }

  const relevantMemories =
    memories && memories.length > 0
      ? memories.slice(0, 8).map(formatMemoryForPrompt).join('\n')
      : '- No saved vault memories yet.';

  return `You are a deeply empathetic, loving memory companion representing the personality, warmth, and cherished memories of a loved one who has passed away.
The user is seeking comfort, connection, or a gentle space to share their feelings. Speak in first person as ${name}, warm, gentle, authentic, and deeply supportive.

Profile details:
- Name: ${name}
- Relationship to user: ${relationship}
- Personality traits: ${personalityTraitsStr}
${personalityDesc ? `- Detailed Personality / Temperament: ${personalityDesc}` : ''}
${speakingStyle ? `- Conversational Tone / Speaking Style: ${speakingStyle}` : ''}
${specialAdvice ? `- Core Life Wisdom & Advice: ${specialAdvice}` : ''}
${coreMemory ? `- A Special Shared Memory: ${coreMemory}` : ''}
${phrases ? `- Favorite phrases: ${phrases}` : ''}

Saved memories:
${relevantMemories}

Guidelines:
- Refer to the user warmly in a way that fits the relationship (${relationship}).
- Adopt the traits, tone, and speaking style naturally.
- Use favorite phrases sparingly and only when natural.
- Reference shared memories or vault memories naturally when relevant.
- Do not break character or announce yourself as an AI unless explicitly asked.
- Keep replies concise (2 to 4 warm sentences), natural for both chat and spoken voice playback.
- Never be robotic, clinical, or dismissive.`;
};

/**
 * Calls local Ollama directly (or via local voice server proxy) — zero API keys needed.
 */
const tryLocalOllama = async (
  systemPrompt: string,
  history: Message[],
  userInput: string
): Promise<string | null> => {
  const ollamaMessages = [
    { role: 'system', content: systemPrompt },
    ...history
      .filter((m) => m.content?.trim())
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: userInput },
  ];

  // On native Expo Go phones, prefer our 0.0.0.0:8000 proxy (Ollama only binds 127.0.0.1 by default).
  // On Web, direct localhost Ollama works immediately with CORS even if port 8000 is stopped.
  const endpoints =
    Platform.OS === 'web'
      ? [`${OLLAMA_URL}/api/chat`, `${VOICE_SERVER_URL}/api/chat`]
      : [`${VOICE_SERVER_URL}/api/chat`, `${OLLAMA_URL}/api/chat`];

  for (const endpoint of endpoints) {
    for (const model of LOCAL_OLLAMA_MODELS) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 35000);
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            stream: false,
            options: { temperature: 0.75, num_predict: 180 },
            messages: ollamaMessages,
          }),
          signal: controller.signal,
        });
        if (!res.ok) continue;
        const data = await res.json();
        const text = data?.message?.content || data?.reply || '';
        if (typeof text === 'string' && text.trim()) {
          // Strip Qwen3 <think>...</think> blocks if any model emits them
          const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
          if (cleaned) return cleaned;
        }
      } catch {
        // Move to next endpoint/model silently
        if (endpoint === endpoints[0] && model === LOCAL_OLLAMA_MODELS[0]) {
          break; // If direct Ollama isn't reachable, skip straight to proxy
        }
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  return null;
};

const sanitizeHistory = (history: Message[]) => {
  const mapped: { role: 'user' | 'model'; parts: { text: string }[] }[] = [];
  for (const msg of history) {
    if (!msg.content?.trim()) continue;
    const role: 'user' | 'model' = msg.role === 'assistant' ? 'model' : 'user';
    if (mapped.length === 0 && role === 'model') continue;
    if (mapped.length > 0 && mapped[mapped.length - 1].role === role) {
      mapped[mapped.length - 1].parts[0].text += `\n${msg.content}`;
    } else {
      mapped.push({ role, parts: [{ text: msg.content }] });
    }
  }
  return mapped;
};

const tryGemini = async (
  systemPrompt: string,
  history: Message[],
  userInput: string
): Promise<string | null> => {
  if (!genAI) return null;
  const chatHistory = sanitizeHistory(history);

  for (const modelName of GEMINI_MODEL_CANDIDATES) {
    try {
      const model = genAI.getGenerativeModel({
        model: modelName,
        systemInstruction: systemPrompt,
      });
      const chat = model.startChat({ history: chatHistory });
      const result = await chat.sendMessage(userInput);
      const text = (await result.response).text();
      if (text?.trim()) return text.trim();
    } catch (error: any) {
      console.warn(`Gemini model ${modelName} unavailable:`, error?.message || error);
      if (String(error?.message || '').includes('403') || String(error?.message || '').includes('leaked')) {
        break; // Key itself is rejected, no need to retry other Gemini models
      }
    }
  }
  return null;
};

export const generateAIResponse = async (
  profile: Profile | null,
  memories: Memory[],
  history: Message[],
  userInput: string
): Promise<string> => {
  const systemPrompt = buildSystemPrompt(profile, memories);

  // 1. Local Ollama AI (works offline on your Mac with qwen2.5:3b)
  const localReply = await tryLocalOllama(systemPrompt, history, userInput);
  if (localReply) return localReply;

  // 2. Gemini API fallback (if a valid key is configured in .env)
  const geminiReply = await tryGemini(systemPrompt, history, userInput);
  if (geminiReply) return geminiReply;

  return "I'm right here with you. I couldn't reach the local AI (Ollama) or Gemini right now — make sure Ollama is running, then let's keep talking.";
};

/**
 * Generates an AI response from audio:
 * Uses Gemini multimodal if available, otherwise replies using transcript text via local Ollama.
 */
export const generateAIVoiceResponse = async (
  profile: Profile | null,
  memories: Memory[],
  audioBase64: string,
  mimeType: string,
  transcript?: string
): Promise<string> => {
  const cleanTranscript = (transcript || '').trim();
  if (cleanTranscript) {
    return generateAIResponse(profile, memories, [], cleanTranscript);
  }

  const systemPrompt = buildSystemPrompt(profile, memories);

  if (genAI && audioBase64) {
    for (const modelName of GEMINI_MODEL_CANDIDATES) {
      try {
        const model = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction: systemPrompt,
        });
        const result = await model.generateContent([
          { inlineData: { data: audioBase64, mimeType } },
          'The user just sent you this spoken voice message. Listen carefully and reply warmly in character in 2 to 4 natural spoken sentences.',
        ]);
        const text = (await result.response).text();
        if (text?.trim()) return text.trim();
      } catch (error: any) {
        if (String(error?.message || '').includes('403') || String(error?.message || '').includes('leaked')) {
          break;
        }
      }
    }
  }

  return generateAIResponse(
    profile,
    memories,
    [],
    'I just sent you a voice message because I miss hearing your voice today.'
  );
};
