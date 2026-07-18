import React, { useEffect } from 'react';
import { View, StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { NavigationContainer, DarkTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

import { colors } from './src/theme';
import { SERVER_URL } from './src/config';
import { useStore } from './src/store';
import { DemoBanner } from './src/components/ui';

import WelcomeScreen from './src/screens/WelcomeScreen';
import TriageScreen from './src/screens/TriageScreen';
import TriageResultScreen from './src/screens/TriageResultScreen';
import BookingScreen from './src/screens/BookingScreen';
import AmbulanceSelectScreen from './src/screens/AmbulanceSelectScreen';
import PaymentScreen from './src/screens/PaymentScreen';
import TrackingScreen from './src/screens/TrackingScreen';
import TripCompleteScreen from './src/screens/TripCompleteScreen';
import DriverScreen from './src/screens/DriverScreen';

const Stack = createNativeStackNavigator();

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: colors.bg,
    card: colors.surface,
    text: colors.text,
    border: colors.border,
    primary: colors.primary,
  },
};

const screenOptions = {
  headerStyle: { backgroundColor: colors.surface },
  headerTintColor: colors.text,
  headerTitleStyle: { fontWeight: '700' },
  contentStyle: { backgroundColor: colors.bg },
};

// Once a trip is live, don't let the header back button unwind the flow.
const lockedOptions = { headerBackVisible: false, gestureEnabled: false, headerLeft: () => null };

export default function App() {
  const setWorld = useStore((s) => s.setWorld);

  // Load map bounds + hospitals from the backend.
  useEffect(() => {
    let cancelled = false;
    fetch(`${SERVER_URL}/api/world`)
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) setWorld(data);
      })
      .catch(() => {
        /* Falls back to DEFAULT_MAP_BOUNDS; hospitals will be empty until reachable. */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <View style={styles.root}>
        <NavigationContainer theme={navTheme}>
          <Stack.Navigator screenOptions={screenOptions}>
            <Stack.Screen name="Welcome" component={WelcomeScreen} options={{ headerShown: false }} />
            <Stack.Screen name="Triage" component={TriageScreen} options={{ title: 'Triage' }} />
            <Stack.Screen name="TriageResult" component={TriageResultScreen} options={{ title: 'Recommendation' }} />
            <Stack.Screen name="Booking" component={BookingScreen} options={{ title: 'Book transport' }} />
            <Stack.Screen name="AmbulanceSelect" component={AmbulanceSelectScreen} options={{ title: 'Choose ambulance' }} />
            <Stack.Screen name="Payment" component={PaymentScreen} options={{ title: 'Payment' }} />
            <Stack.Screen name="Tracking" component={TrackingScreen} options={{ title: 'Live tracking', ...lockedOptions }} />
            <Stack.Screen name="TripComplete" component={TripCompleteScreen} options={{ title: 'Trip complete', ...lockedOptions }} />
            <Stack.Screen name="Driver" component={DriverScreen} options={{ title: 'Driver mode' }} />
          </Stack.Navigator>
        </NavigationContainer>
        <SafeAreaView edges={['bottom']} style={styles.bannerWrap}>
          <DemoBanner />
        </SafeAreaView>
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  bannerWrap: { backgroundColor: '#3a1416' },
});
