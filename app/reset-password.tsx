import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Alert,
} from 'react-native';
import { useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useColorScheme } from 'nativewind';
import { supabase } from '../config/supabaseConfig';
import { useStore } from '../store/useStore';

export default function ResetPasswordScreen() {
  const router = useRouter();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [hasSession, setHasSession] = useState<boolean | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const updatePassword = useStore((state) => state.updatePassword);
  const { colorScheme } = useColorScheme();
  const isDark = colorScheme === 'dark';

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setHasSession(!!session);
    });
  }, []);

  const handleUpdate = async () => {
    setStatusMessage(null);

    if (newPassword.length < 6) {
      const msg = 'Password must be at least 6 characters long.';
      setStatusMessage({ type: 'error', text: msg });
      if (Platform.OS !== 'web') Alert.alert('Invalid Password', msg);
      return;
    }

    if (newPassword !== confirmPassword) {
      const msg = 'Passwords do not match.';
      setStatusMessage({ type: 'error', text: msg });
      if (Platform.OS !== 'web') Alert.alert('Mismatch', msg);
      return;
    }

    setIsLoading(true);
    try {
      await updatePassword(newPassword);
      const msg = 'Your password has been updated! Redirecting...';
      setStatusMessage({ type: 'success', text: msg });
      if (Platform.OS !== 'web') Alert.alert('Success', 'Your password has been updated.');
      setTimeout(() => {
        router.replace('/(tabs)/');
      }, 1000);
    } catch (error: any) {
      const msg = error?.message || 'Could not update password. Your reset link may have expired.';
      setStatusMessage({ type: 'error', text: msg });
      if (Platform.OS !== 'web') Alert.alert('Error', msg);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      className="flex-1 bg-slate-50 dark:bg-slate-950"
    >
      <ScrollView
        contentContainerStyle={{ flexGrow: 1 }}
        className="px-8 pt-20 bg-slate-50 dark:bg-slate-950"
      >
        <TouchableOpacity
          onPress={() => router.replace('/(auth)/login')}
          className="mb-8 w-12 h-12 rounded-2xl bg-white dark:bg-slate-900 border border-purple-100 dark:border-slate-800 items-center justify-center shadow-sm"
        >
          <MaterialCommunityIcons
            name="arrow-left"
            size={24}
            color={isDark ? '#D8B4E2' : '#7C5CBF'}
          />
        </TouchableOpacity>

        <View className="w-16 h-16 rounded-2xl bg-purple-100 dark:bg-slate-900 items-center justify-center mb-6 border border-purple-200 dark:border-slate-800">
          <MaterialCommunityIcons name="shield-key-outline" size={34} color="#7C5CBF" />
        </View>

        <Text
          className="text-4xl text-purple-600 dark:text-purple-300 mb-2"
          style={{ fontFamily: 'Lora_700Bold' }}
        >
          Set New Password
        </Text>
        <Text
          className="text-gray-500 dark:text-gray-400 mb-8 text-base leading-6"
          style={{ fontFamily: 'Inter_400Regular' }}
        >
          Choose a strong password with at least 6 characters.
        </Text>

        {hasSession === false && (
          <View className="mb-6 p-4 rounded-2xl border bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800">
            <Text
              className="text-sm text-amber-700 dark:text-amber-300 leading-5"
              style={{ fontFamily: 'Inter_500Medium' }}
            >
              No active recovery session found. Please open this screen from the password reset link sent to your email.
            </Text>
            <TouchableOpacity
              onPress={() => router.replace('/(auth)/forgot-password')}
              className="mt-3 self-start"
            >
              <Text
                className="text-sm text-purple-600 dark:text-purple-300 font-bold"
                style={{ fontFamily: 'Inter_700Bold' }}
              >
                Request a new reset link →
              </Text>
            </TouchableOpacity>
          </View>
        )}

        <View>
          <Text
            className="text-gray-600 dark:text-gray-400 mb-2 ml-1 font-bold"
            style={{ fontFamily: 'Inter_500Medium' }}
          >
            New Password
          </Text>
          <View className="flex-row items-center bg-white dark:bg-slate-900 rounded-2xl border border-purple-100 dark:border-slate-800 shadow-sm px-4">
            <TextInput
              placeholder="At least 6 characters"
              placeholderTextColor={isDark ? '#6B7280' : '#9CA3AF'}
              value={newPassword}
              onChangeText={setNewPassword}
              secureTextEntry={!showPassword}
              className="flex-1 py-4 text-lg text-slate-800 dark:text-gray-100"
              style={{ fontFamily: 'Inter_400Regular' }}
            />
            <TouchableOpacity onPress={() => setShowPassword((prev) => !prev)} className="p-2">
              <MaterialCommunityIcons
                name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                size={22}
                color={isDark ? '#9CA3AF' : '#6B7280'}
              />
            </TouchableOpacity>
          </View>
        </View>

        <View className="mt-4">
          <Text
            className="text-gray-600 dark:text-gray-400 mb-2 ml-1 font-bold"
            style={{ fontFamily: 'Inter_500Medium' }}
          >
            Confirm Password
          </Text>
          <TextInput
            placeholder="Re-enter new password"
            placeholderTextColor={isDark ? '#6B7280' : '#9CA3AF'}
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            secureTextEntry={!showPassword}
            returnKeyType="done"
            onSubmitEditing={handleUpdate}
            className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-purple-100 dark:border-slate-800 shadow-sm text-lg text-slate-800 dark:text-gray-100"
            style={{ fontFamily: 'Inter_400Regular' }}
          />
        </View>

        {statusMessage && (
          <View
            className={`mt-6 p-4 rounded-2xl border ${
              statusMessage.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800'
                : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900'
            }`}
          >
            <Text
              className={`text-sm leading-5 ${
                statusMessage.type === 'success'
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-red-600 dark:text-red-300'
              }`}
              style={{ fontFamily: 'Inter_500Medium' }}
            >
              {statusMessage.text}
            </Text>
          </View>
        )}

        <TouchableOpacity
          onPress={handleUpdate}
          disabled={isLoading || hasSession === false}
          className={`bg-purple-600 py-4 rounded-2xl mt-8 shadow-lg ${
            isLoading || hasSession === false ? 'opacity-60' : ''
          }`}
        >
          <Text
            className="text-white text-center text-lg font-bold"
            style={{ fontFamily: 'Inter_700Bold' }}
          >
            {isLoading ? 'Updating...' : 'Update Password'}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
