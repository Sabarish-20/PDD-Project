import React, { useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, KeyboardAvoidingView, Platform, ScrollView, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useColorScheme } from 'nativewind';
import { useStore } from '../../store/useStore';

export default function LoginScreen() {
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const login = useStore((state) => state.login);
  const { colorScheme } = useColorScheme();
  const isDark = colorScheme === 'dark';

  const handleLogin = async () => {
    setErrorBanner(null);
    if (!username.trim() || !password) {
      const msg = "Please enter your username (or email) and password.";
      setErrorBanner(msg);
      if (Platform.OS !== 'web') Alert.alert("Error", msg);
      return;
    }

    setIsLoading(true);
    try {
      await login(username, password);
      router.replace('/(tabs)/');
    } catch (error: any) {
      console.error("Login failed:", error);
      const msg =
        error.message === 'Invalid login credentials'
          ? "Invalid username/email or password. You can reset your password or sign up."
          : error.message || "Failed to login";
      setErrorBanner(msg);
      if (Platform.OS !== 'web') Alert.alert("Login Failed", msg);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView 
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'} 
      className="flex-1 bg-slate-50 dark:bg-slate-950"
    >
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} className="px-8 pt-20 bg-slate-50 dark:bg-slate-950">
        <TouchableOpacity 
          onPress={() => {
            if (router.canGoBack()) {
              router.back();
            } else {
              router.replace('/onboarding');
            }
          }} 
          className="mb-8 w-12 h-12 rounded-2xl bg-white dark:bg-slate-900 border border-purple-100 dark:border-slate-800 items-center justify-center shadow-sm"
        >
          <MaterialCommunityIcons name="arrow-left" size={24} color={isDark ? "#D8B4E2" : "#7C5CBF"} />
        </TouchableOpacity>

        <Text className="text-4xl text-purple-600 dark:text-purple-300 mb-2" style={{ fontFamily: 'Lora_700Bold' }}>
          Welcome Back
        </Text>
        <Text className="text-gray-500 dark:text-gray-400 mb-10 text-lg" style={{ fontFamily: 'Inter_400Regular' }}>
          Continue your journey of remembrance.
        </Text>

        <View className="space-y-6">
          <View>
            <Text className="text-gray-600 dark:text-gray-400 mb-2 ml-1 font-bold" style={{ fontFamily: 'Inter_500Medium' }}>
              Username or Email
            </Text>
            <TextInput
              placeholder="Enter username or email"
              placeholderTextColor={isDark ? '#6B7280' : '#9CA3AF'}
              value={username}
              onChangeText={setUsername}
              autoCapitalize="none"
              keyboardType="email-address"
              className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-purple-100 dark:border-slate-800 shadow-sm text-lg text-slate-800 dark:text-gray-100"
              style={{ fontFamily: 'Inter_400Regular' }}
            />
          </View>

          <View className="mt-4">
            <Text className="text-gray-600 dark:text-gray-400 mb-2 ml-1 font-bold" style={{ fontFamily: 'Inter_500Medium' }}>
              Password
            </Text>
            <TextInput
              placeholder="••••••••"
              placeholderTextColor={isDark ? '#6B7280' : '#9CA3AF'}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              returnKeyType="done"
              onSubmitEditing={handleLogin}
              className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-purple-100 dark:border-slate-800 shadow-sm text-lg text-slate-800 dark:text-gray-100"
              style={{ fontFamily: 'Inter_400Regular' }}
            />
            <TouchableOpacity
              onPress={() => router.push('/(auth)/forgot-password')}
              className="self-end mt-3 mr-1"
            >
              <Text className="text-purple-600 dark:text-purple-300 text-sm font-bold" style={{ fontFamily: 'Inter_500Medium' }}>
                Forgot Password?
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {errorBanner && (
          <View className="mt-4 p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900">
            <Text className="text-red-600 dark:text-red-300 text-sm" style={{ fontFamily: 'Inter_500Medium' }}>
              {errorBanner}
            </Text>
          </View>
        )}

        <TouchableOpacity
          onPress={handleLogin}
          disabled={isLoading}
          className={`bg-purple-600 py-4 rounded-2xl mt-8 shadow-lg ${isLoading ? 'opacity-70' : ''}`}
        >
          <Text className="text-white text-center text-xl font-bold" style={{ fontFamily: 'Inter_700Bold' }}>
            {isLoading ? 'Signing In...' : 'Login'}
          </Text>
        </TouchableOpacity>

        <View className="flex-row justify-center mt-8 pb-10">
          <Text className="text-gray-500 dark:text-gray-400 text-lg" style={{ fontFamily: 'Inter_400Regular' }}>
            Don't have an account?{" "}
          </Text>
          <TouchableOpacity onPress={() => router.push('/(auth)/register')}>
            <Text className="text-purple-600 dark:text-purple-300 font-bold text-lg" style={{ fontFamily: 'Inter_700Bold' }}>
              Sign Up
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
