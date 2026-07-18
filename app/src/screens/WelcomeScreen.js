import React, { useState } from 'react';
import { View, TextInput, StyleSheet, ScrollView } from 'react-native';
import { Screen, Card, Button, H1, H2, Body, Muted } from '../components/ui';
import { colors, radius, spacing, font } from '../theme';
import { useStore } from '../store';

export default function WelcomeScreen({ navigation }) {
  const setUser = useStore((s) => s.setUser);
  const resetTrip = useStore((s) => s.resetTrip);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');

  const canContinue = name.trim().length > 1;

  function go(role) {
    setUser({ name: name.trim() || 'Guest', phone: phone.trim() });
    resetTrip();
    if (role === 'driver') navigation.navigate('Driver');
    else navigation.navigate('Triage');
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <H1>🚑 Dispatcher</H1>
        <Muted style={{ marginTop: 4 }}>
          On-demand private ambulance booking — a prototype.
        </Muted>

        <Card style={{ marginTop: spacing(3) }}>
          <H2>Sign in</H2>
          <Muted style={{ marginBottom: spacing(2) }}>
            Mock sign-in only. No SMS, no password, nothing stored.
          </Muted>

          <Body style={styles.fieldLabel}>Full name</Body>
          <TextInput
            style={styles.input}
            placeholder="e.g. Alex Rivera"
            placeholderTextColor={colors.textMuted}
            value={name}
            onChangeText={setName}
          />

          <Body style={[styles.fieldLabel, { marginTop: spacing(1.5) }]}>Phone (optional)</Body>
          <TextInput
            style={styles.input}
            placeholder="e.g. 555-0142"
            placeholderTextColor={colors.textMuted}
            keyboardType="phone-pad"
            value={phone}
            onChangeText={setPhone}
          />

          <Button
            label="Continue as Patient"
            onPress={() => go('patient')}
            disabled={!canContinue}
            style={{ marginTop: spacing(2.5) }}
          />
          <Button
            label="Switch to Driver mode"
            variant="outline"
            onPress={() => go('driver')}
            disabled={!canContinue}
            style={{ marginTop: spacing(1.25) }}
          />
        </Card>

        <Card style={{ marginTop: spacing(2), borderColor: colors.danger }}>
          <Body style={{ fontWeight: '700', color: '#ffb4b6' }}>⚠️ This is a demo</Body>
          <Muted style={{ marginTop: 4 }}>
            Not connected to real ambulances, emergency services, or payments. In a
            real emergency, call your local emergency number immediately.
          </Muted>
        </Card>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing(2.5), paddingBottom: spacing(5) },
  fieldLabel: { fontSize: font.small, color: colors.textMuted, marginBottom: 6 },
  input: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing(1.5),
    paddingVertical: spacing(1.5),
    color: colors.text,
    fontSize: font.body,
  },
});
