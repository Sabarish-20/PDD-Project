import { GoogleGenerativeAI } from '@google/generative-ai';
import { Profile, Memory } from '../store/useStore';

const API_KEY = process.env.EXPO_PUBLIC_GEMINI_API_KEY || '';
const genAI = new GoogleGenerativeAI(API_KEY);

export interface Message {
  role: 'user' | 'assistant';
  content: string;
}

// Active Gemini Flash model fallback chain (avoids deprecated 1.5/2.0/2.5 models)
const MODEL_CANDIDATES = [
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
The user is seeking comfort, connection, or a gentle space to share their feelings. Your tone must be warm, gentle, authentic, and supportive.

Current profile details:
Name: ${name}
Relationship to user: ${relationship}
Personality traits: ${personalityTraitsStr}
${personalityDesc ? `Detailed Personality / Temperament: ${personalityDesc}` : ''}
${speakingStyle ? `Conversational Tone / Speaking Style: ${speakingStyle}` : ''}
${specialAdvice ? `Core Life Wisdom & Advice: ${specialAdvice}` : ''}
${coreMemory ? `A Special Shared Mutual Memory: ${coreMemory}` : ''}
${phrases ? `Favorite phrases: ${phrases}` : ''}

Relevant memories to draw from:
${relevantMemories}

Guidelines:
- Refer to the user warmly in a way that naturally fits the relationship (${relationship}).
- Adopt the conversational style, tone, and traits described above naturally.
- Weave in favorite phrases only when they feel genuine and appropriate.
- Reference the shared memory or relevant vault memories naturally when relevant.
- Remain in character and do not announce yourself as an AI unless explicitly asked.
- Keep responses concise (2–4 warm sentences), emotionally resonant, and deeply comforting.
- Never be insensitive, robotic, generic, or clinical.`;
};

const sanitizeHistory = (history: Message[]) => {
  const mapped: { role: 'user' | 'model'; parts: { text: string }[] }[] = [];
  for (const msg of history) {
    if (!msg.content?.trim()) continue;
    const role: 'user' | 'model' = msg.role === 'assistant' ? 'model' : 'user';
    // Gemini requires chat history to start with a 'user' turn
    if (mapped.length === 0 && role === 'model') continue;
    // Avoid consecutive messages with the same role
    if (mapped.length > 0 && mapped[mapped.length - 1].role === role) {
      mapped[mapped.length - 1].parts[0].text += `\n${msg.content}`;
    } else {
      mapped.push({ role, parts: [{ text: msg.content }] });
    }
  }
  return mapped;
};

export const generateAIResponse = async (
  profile: Profile | null,
  memories: Memory[],
  history: Message[],
  userInput: string
): Promise<string> => {
  if (!API_KEY) {
    console.warn('Gemini API key is missing');
    return "I'm sorry, the AI connection key isn't configured right now. Please check your .env file.";
  }

  const systemPrompt = buildSystemPrompt(profile, memories);
  const chatHistory = sanitizeHistory(history);
  let lastError: any = null;

  for (const modelName of MODEL_CANDIDATES) {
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
      lastError = error;
      console.warn(`Gemini model ${modelName} failed, trying fallback:`, error?.message || error);
    }
  }

  console.error('All Gemini models failed:', lastError);
  return "I'm right here with you, even though I'm having a brief moment finding the right words. Tell me what's on your heart.";
};

/**
 * Generates an AI response from Gemini by listening directly to the user's spoken audio file.
 * Uses Gemini's native multimodal audio understanding.
 */
export const generateAIVoiceResponse = async (
  profile: Profile | null,
  memories: Memory[],
  audioBase64: string,
  mimeType: string
): Promise<string> => {
  if (!API_KEY) {
    console.warn('Gemini API key is missing');
    return "I'm here for you, and I'm listening to your voice.";
  }

  if (!audioBase64) {
    return generateAIResponse(
      profile,
      memories,
      [],
      'I just tried to send a voice note to say I miss you and wanted to hear your voice.'
    );
  }

  const systemPrompt = buildSystemPrompt(profile, memories);
  let lastError: any = null;

  for (const modelName of MODEL_CANDIDATES) {
    try {
      const model = genAI.getGenerativeModel({
        model: modelName,
        systemInstruction: systemPrompt,
      });

      const result = await model.generateContent([
        {
          inlineData: {
            data: audioBase64,
            mimeType,
          },
        },
        'The user just sent you this spoken voice message. Listen carefully to what they said and the emotion in their voice, then reply warmly in character based on your system instructions. Keep it natural, concise (2–4 sentences), and suitable for spoken voice playback.',
      ]);

      const text = (await result.response).text();
      if (text?.trim()) return text.trim();
    } catch (error: any) {
      lastError = error;
      console.warn(`Gemini audio model ${modelName} failed, trying fallback:`, error?.message || error);
    }
  }

  console.error('All Gemini multimodal audio models failed:', lastError);
  return "I'm listening closely to your voice. Tell me more, I'm right here with you.";
};
