import { create } from 'zustand';
import { supabase } from '../config/supabaseConfig';

export interface EnrichedTraits {
  selected?: string[];
  personalityDesc?: string;
  speakingStyle?: string;
  specialAdvice?: string;
  coreMemory?: string;
}

export interface Profile {
  id?: string;
  name: string;
  relationship: string;
  avatar?: string;
  phrases?: string[];
  traits?: EnrichedTraits | string[];
  voiceId?: string;
  voiceModelUrl?: string;
}

export interface Memory {
  id: string;
  type: 'photo' | 'video' | 'audio' | 'text';
  title: string;
  content: string;
  emotion: string;
  date: string;
}

export interface JournalEntry {
  id: string;
  preview: string;
  mood: string;
  date: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

// Maps app mood emojis <-> Supabase integer column (journal_entries.mood)
const MOOD_EMOJI_TO_INT: Record<string, number> = {
  '😢': 1,
  '😔': 2,
  '😐': 3,
  '🙂': 4,
  '😊': 5,
};

const MOOD_INT_TO_EMOJI: Record<number, string> = {
  0: '😢',
  1: '😢',
  2: '😔',
  3: '😐',
  4: '🙂',
  5: '😊',
};

const parsePhrases = (alwaysSaid?: string | null): string[] => {
  if (!alwaysSaid) return [];
  try {
    const parsed = JSON.parse(alwaysSaid);
    if (Array.isArray(parsed)) return parsed.filter((p) => typeof p === 'string' && p.trim());
  } catch {
    // Plain text fallback
  }
  return alwaysSaid
    .split(/\n|\|/)
    .map((s) => s.trim())
    .filter(Boolean);
};

const parseDescriptionMeta = (
  description?: string | null
): {
  personalityDesc: string;
  speakingStyle: string;
  specialAdvice: string;
  coreMemory: string;
  voiceModelUrl: string;
} => {
  if (!description) {
    return { personalityDesc: '', speakingStyle: '', specialAdvice: '', coreMemory: '', voiceModelUrl: '' };
  }
  try {
    const parsed = JSON.parse(description);
    if (parsed && typeof parsed === 'object') {
      return {
        personalityDesc: parsed.personalityDesc || '',
        speakingStyle: parsed.speakingStyle || '',
        specialAdvice: parsed.specialAdvice || '',
        coreMemory: parsed.coreMemory || '',
        voiceModelUrl: parsed.voiceModelUrl || '',
      };
    }
  } catch {
    // Legacy plain-text description
  }
  return {
    personalityDesc: description,
    speakingStyle: '',
    specialAdvice: '',
    coreMemory: '',
    voiceModelUrl: '',
  };
};

const mapDbProfileToApp = (row: any): Profile => {
  const meta = parseDescriptionMeta(row.description);
  const selectedTraits = Array.isArray(row.personality_traits) ? row.personality_traits : [];
  return {
    id: row.id,
    name: row.full_name || 'Loved One',
    relationship: row.relationship || 'Loved One',
    avatar: row.profile_photo_url || undefined,
    phrases: parsePhrases(row.always_said),
    traits: {
      selected: selectedTraits,
      personalityDesc: meta.personalityDesc,
      speakingStyle: meta.speakingStyle,
      specialAdvice: meta.specialAdvice,
      coreMemory: meta.coreMemory,
    },
    voiceId: row.voice_id || undefined,
    voiceModelUrl: meta.voiceModelUrl || undefined,
  };
};

const normalizeUsername = (username: string) => username.trim().toLowerCase().replace(/\s+/g, '');

export const toAuthEmail = (identifier: string): string => {
  const cleaned = identifier.trim().toLowerCase();
  if (!cleaned) return '';
  return cleaned.includes('@') ? cleaned : `${normalizeUsername(cleaned)}@griefbridge.app`;
};

const formatDateOnly = (value?: string | null): string => {
  if (!value) {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return String(value).slice(0, 10);
};

interface AppState {
  isAuthenticated: boolean;
  username: string | null;
  profile: Profile | null;
  memories: Memory[];
  journalEntries: JournalEntry[];
  messages: ChatMessage[];
  hasCompletedOnboarding: boolean;
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, password: string) => Promise<void>;
  requestPasswordReset: (identifier: string, redirectTo?: string) => Promise<{ email: string; isVirtualEmail: boolean }>;
  logout: () => Promise<void>;
  fetchUserData: () => Promise<void>;
  saveProfile: (profile: Profile) => Promise<void>;
  addMemory: (memory: Omit<Memory, 'id'>) => Promise<void>;
  updateUsername: (newUsername: string) => Promise<void>;
  updatePassword: (newPassword: string) => Promise<void>;
  addJournalEntry: (content: string, mood: string, date: string) => Promise<void>;
  addMessage: (message: ChatMessage) => void;
  clearMessages: () => void;
  completeOnboarding: () => void;
}

export const useStore = create<AppState>((set, get) => ({
  isAuthenticated: false,
  username: null,
  profile: null,
  memories: [],
  journalEntries: [],
  messages: [],
  hasCompletedOnboarding: false,

  login: async (username, password) => {
    const email = toAuthEmail(username);
    if (!email) throw new Error('Please enter a valid username or email.');
    const displayUser = email.includes('@griefbridge.app') ? email.split('@')[0] : email;
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    set({ isAuthenticated: true, username: displayUser });
    await get().fetchUserData();
  },

  register: async (username, password) => {
    const email = toAuthEmail(username);
    if (!email) throw new Error('Please enter a valid username or email.');
    if (password.length < 6) throw new Error('Password must be at least 6 characters.');
    const displayUser = email.includes('@griefbridge.app') ? email.split('@')[0] : email;
    const { data, error } = await supabase.auth.signUp({ email, password });
    if (error) throw error;
    if (!data.session) {
      throw new Error('Account created! Please check your email inbox to confirm your account before signing in.');
    }
    set({ isAuthenticated: true, username: displayUser });
  },

  requestPasswordReset: async (identifier, redirectTo) => {
    const email = toAuthEmail(identifier);
    if (!email) throw new Error('Please enter your username or email address.');
    const isVirtualEmail = email.endsWith('@griefbridge.app');
    if (isVirtualEmail) {
      return { email, isVirtualEmail: true };
    }
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo,
    });
    if (error) throw error;
    return { email, isVirtualEmail: false };
  },

  logout: async () => {
    await supabase.auth.signOut().catch(() => {});
    set({
      isAuthenticated: false,
      username: null,
      profile: null,
      memories: [],
      journalEntries: [],
      messages: [],
    });
  },

  fetchUserData: async () => {
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;

      const username = user.email?.split('@')[0] || null;
      set({ username });

      const { data: profileRows, error: profileErr } = await supabase
        .from('profiles')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(1);

      if (profileErr) console.warn('Profile fetch error:', profileErr.message);
      if (profileRows && profileRows.length > 0) {
        set({ profile: mapDbProfileToApp(profileRows[0]) });
      } else {
        set({ profile: null });
      }

      const { data: memories, error: memErr } = await supabase
        .from('memories')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });

      if (memErr) console.warn('Memories fetch error:', memErr.message);
      if (memories) {
        set({
          memories: memories.map((m: any) => {
            const rawType = String(m.type || '').toLowerCase();
            const normalizedType: Memory['type'] =
              rawType === 'photo' || rawType === 'image'
                ? 'photo'
                : rawType === 'video'
                ? 'video'
                : rawType === 'audio' || rawType === 'voice'
                ? 'audio'
                : 'text';
            return {
              id: m.id,
              type: normalizedType,
              title: m.title || 'Untitled Memory',
              content: m.content || '',
              emotion: m.emotion || 'Peaceful',
              date: formatDateOnly(m.memory_date || m.created_at),
            };
          }),
        });
      }

      const { data: journals, error: jErr } = await supabase
        .from('journal_entries')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });

      if (jErr) console.warn('Journals fetch error:', jErr.message);
      if (journals) {
        set({
          journalEntries: journals.map((j: any) => ({
            id: j.id,
            preview: j.content || j.text || j.preview || '',
            mood: MOOD_INT_TO_EMOJI[Number(j.mood)] || '😐',
            date: formatDateOnly(j.date || j.created_at),
          })),
        });
      }
    } catch (e) {
      console.error('Error fetching user data:', e);
    }
  },

  saveProfile: async (profileData) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new Error('You must be logged in to save a profile.');

    const selectedTraits = Array.isArray(profileData.traits)
      ? profileData.traits
      : profileData.traits?.selected || [];

    const descriptionPayload = JSON.stringify({
      personalityDesc: !Array.isArray(profileData.traits) ? profileData.traits?.personalityDesc || '' : '',
      speakingStyle: !Array.isArray(profileData.traits) ? profileData.traits?.speakingStyle || '' : '',
      specialAdvice: !Array.isArray(profileData.traits) ? profileData.traits?.specialAdvice || '' : '',
      coreMemory: !Array.isArray(profileData.traits) ? profileData.traits?.coreMemory || '' : '',
      voiceModelUrl: profileData.voiceModelUrl || '',
    });

    const dbPayload = {
      user_id: user.id,
      full_name: profileData.name || 'Loved One',
      relationship: profileData.relationship || 'Loved One',
      profile_photo_url: profileData.avatar || null,
      personality_traits: selectedTraits,
      always_said: JSON.stringify(profileData.phrases || []),
      voice_id: profileData.voiceId || null,
      description: descriptionPayload,
    };

    const existingId = profileData.id || get().profile?.id;

    let savedRow: any;
    if (existingId) {
      const { data, error } = await supabase
        .from('profiles')
        .update(dbPayload)
        .eq('id', existingId)
        .eq('user_id', user.id)
        .select()
        .single();
      if (error) throw error;
      savedRow = data;
    } else {
      const { data, error } = await supabase
        .from('profiles')
        .insert(dbPayload)
        .select()
        .single();
      if (error) throw error;
      savedRow = data;
    }

    set({ profile: mapDbProfileToApp(savedRow) });
  },

  addMemory: async (memoryData) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new Error('You must be logged in to add a memory.');

    const profileId = get().profile?.id || null;
    const { data, error } = await supabase
      .from('memories')
      .insert({
        user_id: user.id,
        profile_id: profileId,
        type: memoryData.type,
        title: memoryData.title,
        content: memoryData.content,
        emotion: memoryData.emotion,
        memory_date: `${memoryData.date}T12:00:00.000Z`,
      })
      .select()
      .single();

    if (error) throw error;

    const mapped: Memory = {
      id: data.id,
      type: data.type,
      title: data.title,
      content: data.content,
      emotion: data.emotion,
      date: formatDateOnly(data.memory_date || memoryData.date),
    };
    set((state) => ({ memories: [mapped, ...state.memories] }));
  },

  updateUsername: async (newUsername) => {
    const cleanUser = normalizeUsername(newUsername);
    if (!cleanUser) throw new Error('Please enter a valid username.');
    const newEmail = `${cleanUser}@griefbridge.app`;
    const { error } = await supabase.auth.updateUser({ email: newEmail });
    if (error) throw error;
    set({ username: cleanUser });
  },

  updatePassword: async (newPassword) => {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
  },

  addJournalEntry: async (content, mood, date) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new Error('You must be logged in to save a journal entry.');

    const profileId = get().profile?.id || null;
    const moodInt = MOOD_EMOJI_TO_INT[mood] || 3;

    const { data, error } = await supabase
      .from('journal_entries')
      .insert({
        user_id: user.id,
        profile_id: profileId,
        content,
        text: content,
        preview: content.slice(0, 140),
        mood: moodInt,
        date,
        timestamp: Date.now(),
      })
      .select()
      .single();

    if (error) throw error;
    set((state) => ({
      journalEntries: [
        {
          id: data.id,
          preview: data.content || content,
          mood: MOOD_INT_TO_EMOJI[Number(data.mood)] || mood,
          date: formatDateOnly(data.date || date),
        },
        ...state.journalEntries,
      ],
    }));
  },

  addMessage: (message) => {
    set((state) => ({ messages: [...state.messages, message] }));
  },

  clearMessages: () => {
    set({ messages: [] });
  },

  completeOnboarding: () => {
    set({ hasCompletedOnboarding: true });
  },
}));
