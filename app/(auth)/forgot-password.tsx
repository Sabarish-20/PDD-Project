import React, { useState } from 'react';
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
import * as Linking from 'expo-linking';
import { useStore } from '../../store/useStore';

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  const requestPasswordReset = useStore((state) => state.requestPasswordReset);
  const { colorScheme } = useColorScheme();
  const isDark = colorScheme === 'dark';

  const getRedirectUrl = () => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      return `${window.location.origin}/reset-password`;
    }
    return Linking.createURL('/reset-password');
  };

  const handleReset = async () => {
    const trimmed = identifier.trim();
    if (!trimmed) {
      const msg = 'Please enter your email address or username.';
      setStatusMessage({ type: 'error', text: msg });
      if (Platform.OS !== 'web') Alert.alert('Missing Field', msg);
      return;
    }

    setIsLoading(true);
    setStatusMessage(null);
    try {
      const redirectTo = getRedirectUrl();
      const { email, isVirtualEmail } = await requestPasswordReset(trimmed, redirectTo);

      if (isVirtualEmail) {
        const msg = `Username accounts use an internal address (${email}) that cannot receive emails. Please enter a real registered email address (like your Gmail), or ask the project admin to reset the password in Supabase Dashboard → Authentication → Users.`;
        setStatusMessage({ type: 'warning', text: msg });
        if (Platform.OS !== 'web') Alert.alert('Email Required for Reset', msg);
      } else {
        const msg = `Password reset link sent to ${email}. Check your inbox (and spam folder) and open the link to set a new password.`;
        setStatusMessage({ type: 'success', text: msg });
        if (Platform.OS !== 'web') Alert.alert('Check Your Email', msg);
      }
    } catch (error: any) {
      const msg = error?.message || 'Could not send reset link. Please try again.';
      setStatusMessage({ type: 'error', text: msg });
      if (Platform.OS !== 'web') Alert.alert('Reset Error', msg);
    } finally {
      setIsLoading(false);
    }
  };

  const bannerClasses =
    statusMessage?.type === 'success'
      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800'
      : statusMessage?.type === 'warning'
      ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800'
      : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900';

  const bannerTextClasses =
    statusMessage?.type === 'success'
      ? 'text-emerald-700 dark:text-emerald-300'
      : statusMessage?.type === 'warning'
      ? 'text-amber-700 dark:text-amber-300'
      : 'text-red-600 dark:text-red-300';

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
          onPress={() => {
            if (router.canGoBack()) {
              router.back();
            } else {
              router.replace('/(auth)/login');
            }
          }}
          className="mb-8 w-12 h-12 rounded-2xl bg-white dark:bg-slate-900 border border-purple-100 dark:border-slate-800 items-center justify-center shadow-sm"
        >
          <MaterialCommunityIcons
            name="arrow-left"
            size={24}
            color={isDark ? '#D8B4E2' : '#7C5CBF'}
          />
        </TouchableOpacity>

        <View className="w-16 h-16 rounded-2xl bg-purple-100 dark:bg-slate-900 items-center justify-center mb-6 border border-purple-200 dark:border-slate-800">
          <MaterialCommunityIcons name="lock-reset" size={34} color="#7C5CBF" />
        </View>

        <Text
          className="text-4xl text-purple-600 dark:text-purple-300 mb-2"
          style={{ fontFamily: 'Lora_700Bold' }}
        >
          Reset Password
        </Text>
        <Text
          className="text-gray-500 dark:text-gray-400 mb-8 text-base leading-6"
          style={{ fontFamily: 'Inter_400Regular' }}
        >
          Enter the email address associated with your account and we'll send you a secure link to choose a new password.
        </Text>

        <View>
          <Text
            className="text-gray-600 dark:text-gray-400 mb-2 ml-1 font-bold"
            style={{ fontFamily: 'Inter_500Medium' }}
          >
            Email Address or Username
          </Text>
          <TextInput
            placeholder="you@example.com"
            placeholderTextColor={isDark ? '#6B7280' : '#9CA3AF'}
            value={identifier}
            onChangeText={setIdentifier}
            autoCapitalize="none"
            keyboardType="email-address"
            returnKeyType="send"
            onSubmitEditing={handleReset}
            className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-purple-100 dark:border-slate-800 shadow-sm text-lg text-slate-800 dark:text-gray-100"
            style={{ fontFamily: 'Inter_400Regular' }}
          />
        </View>

        {statusMessage && (
          <View className={`mt-6 p-4 rounded-2xl border ${bannerClasses}`}>
            <Text
              className={`text-sm leading-5 ${bannerTextClasses}`}
              style={{ fontFamily: 'Inter_500Medium' }}
            >
              {statusMessage.text}
            </Text>
          </View>
        )}

        <TouchableOpacity
          onPress={handleReset}
          disabled={isLoading}
          className={`bg-purple-600 py-4 rounded-2xl mt-8 shadow-lg ${
            isLoading ? 'opacity-70' : ''
          }`}
        >
          <Text
            className="text-white text-center text-lg font-bold"
            style={{ fontFamily: 'Inter_700Bold' }}
          >
            {isLoading ? 'Sending Link...' : 'Send Reset Link'}
          </Text>
        </TouchableOpacity>

        <View className="flex-row justify-center mt-8 pb-10">
          <Text
            className="text-gray-500 dark:text-gray-400 text-base"
            style={{ fontFamily: 'Inter_400Regular' }}
          >
            Remembered your password?{' '}
          </Text>
          <TouchableOpacity onPress={() => router.replace('/(auth)/login')}>
            <Text
              className="text-purple-600 dark:text-purple-300 font-bold text-base"
              style={{ fontFamily: 'Inter_700Bold' }}
            >
              Back to Login
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
