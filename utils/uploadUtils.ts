import { Platform } from 'react-native';
import { supabase } from '../config/supabaseConfig';
import * as FileSystem from 'expo-file-system/legacy';
import { decode } from 'base64-arraybuffer';

const MIME_MAP: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

/**
 * Uploads a file (image, audio, video) to Supabase Storage and returns the public URL.
 * Supports both native (iOS/Android) and Web URIs.
 */
export const uploadFileToBackend = async (uri: string): Promise<string> => {
  try {
    const cleanUri = uri.split('?')[0];
    let extension = cleanUri.split('.').pop()?.toLowerCase() || '';

    if (Platform.OS === 'web' || uri.startsWith('blob:') || uri.startsWith('data:')) {
      const response = await fetch(uri);
      const blob = await response.blob();
      const contentType = blob.type || MIME_MAP[extension] || 'application/octet-stream';
      if (!extension || extension.length > 5) {
        extension = contentType.split('/')[1]?.replace('mpeg', 'mp3').replace('quicktime', 'mov') || 'bin';
      }
      const fileName = `${Date.now()}-${Math.random().toString(36).substring(7)}.${extension}`;

      const { error } = await supabase.storage
        .from('media')
        .upload(fileName, blob, { contentType, upsert: true });

      if (error) {
        console.error('Supabase storage error:', error);
        throw error;
      }

      const { data: publicUrlData } = supabase.storage.from('media').getPublicUrl(fileName);
      return publicUrlData.publicUrl;
    }

    if (!extension || extension.length > 5) extension = 'jpg';
    const contentType = MIME_MAP[extension] || 'application/octet-stream';
    const fileName = `${Date.now()}-${Math.random().toString(36).substring(7)}.${extension}`;

    const base64 = await FileSystem.readAsStringAsync(uri, { encoding: 'base64' });

    const { error } = await supabase.storage
      .from('media')
      .upload(fileName, decode(base64), { contentType, upsert: true });

    if (error) {
      console.error('Supabase storage error:', error);
      throw error;
    }

    const { data: publicUrlData } = supabase.storage.from('media').getPublicUrl(fileName);
    return publicUrlData.publicUrl;
  } catch (error) {
    console.error('Error uploading file to Supabase:', error);
    throw error;
  }
};
