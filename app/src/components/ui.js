// Small shared UI primitives used across screens.

import React from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  SafeAreaView,
} from 'react-native';
import { colors, radius, spacing, font } from '../theme';

export function Screen({ children, style }) {
  return (
    <SafeAreaView style={[styles.screen, style]}>{children}</SafeAreaView>
  );
}

export function Card({ children, style }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  loading = false,
  style,
}) {
  const bg =
    variant === 'primary'
      ? colors.primary
      : variant === 'danger'
      ? colors.danger
      : variant === 'success'
      ? colors.success
      : 'transparent';
  const isOutline = variant === 'outline';
  return (
    <Pressable
      onPress={disabled || loading ? undefined : onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 },
        isOutline && styles.buttonOutline,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={isOutline ? colors.text : '#fff'} />
      ) : (
        <Text style={[styles.buttonText, isOutline && { color: colors.text }]}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

export function Pill({ label, color = colors.primary }) {
  return (
    <View style={[styles.pill, { borderColor: color }]}>
      <Text style={[styles.pillText, { color }]}>{label}</Text>
    </View>
  );
}

export function H1({ children, style }) {
  return <Text style={[styles.h1, style]}>{children}</Text>;
}
export function H2({ children, style }) {
  return <Text style={[styles.h2, style]}>{children}</Text>;
}
export function Body({ children, style }) {
  return <Text style={[styles.body, style]}>{children}</Text>;
}
export function Muted({ children, style }) {
  return <Text style={[styles.muted, style]}>{children}</Text>;
}

// Persistent demo disclaimer — required given the subject matter.
export function DemoBanner() {
  return (
    <View style={styles.demoBanner}>
      <Text style={styles.demoBannerText}>
        Demo Only — Not for real emergencies. Call your local emergency number in
        a real crisis.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing(2),
  },
  button: {
    borderRadius: radius.md,
    paddingVertical: spacing(1.75),
    paddingHorizontal: spacing(2.5),
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonOutline: {
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  buttonText: { color: '#fff', fontSize: font.body, fontWeight: '700' },
  pill: {
    borderWidth: 1.5,
    borderRadius: radius.pill,
    paddingVertical: 3,
    paddingHorizontal: spacing(1.25),
    alignSelf: 'flex-start',
  },
  pillText: { fontSize: font.tiny, fontWeight: '800', letterSpacing: 0.4 },
  h1: { color: colors.text, fontSize: font.h1, fontWeight: '800' },
  h2: { color: colors.text, fontSize: font.h2, fontWeight: '700' },
  body: { color: colors.text, fontSize: font.body, lineHeight: 22 },
  muted: { color: colors.textMuted, fontSize: font.small, lineHeight: 20 },
  demoBanner: {
    backgroundColor: '#3a1416',
    borderTopWidth: 1,
    borderTopColor: colors.danger,
    paddingVertical: spacing(1),
    paddingHorizontal: spacing(2),
  },
  demoBannerText: {
    color: '#ffb4b6',
    fontSize: font.tiny,
    textAlign: 'center',
    fontWeight: '600',
  },
});
