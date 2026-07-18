import React from 'react';
import { View, StyleSheet, ScrollView, Linking } from 'react-native';
import { Screen, Card, Button, H1, H2, Body, Muted, Pill } from '../components/ui';
import { colors, spacing, font, radius } from '../theme';
import { useStore } from '../store';
import { TIERS, tierLabel } from '../triage/triageRules';

function ReasonList({ reasons }) {
  if (!reasons?.length) return null;
  return (
    <View style={{ marginTop: spacing(1.5) }}>
      <Muted style={{ marginBottom: 4 }}>Based on your answers:</Muted>
      {reasons.map((r, i) => (
        <Body key={i} style={styles.reason}>
          • {r}
        </Body>
      ))}
    </View>
  );
}

export default function TriageResultScreen({ navigation }) {
  const result = useStore((s) => s.triageResult);

  if (!result) {
    return (
      <Screen>
        <View style={styles.center}>
          <Muted>No triage result. Please retake the questionnaire.</Muted>
          <Button
            label="Back to triage"
            variant="outline"
            onPress={() => navigation.navigate('Triage')}
            style={{ marginTop: spacing(2) }}
          />
        </View>
      </Screen>
    );
  }

  // ---- CRITICAL: hard stop, no booking path shown ----
  if (result.tier === TIERS.CRITICAL) {
    return (
      <Screen style={{ backgroundColor: '#2a0d0f' }}>
        <ScrollView contentContainerStyle={styles.content}>
          <Body style={styles.criticalBadge}>POSSIBLE EMERGENCY</Body>
          <H1 style={{ color: '#fff', marginTop: spacing(1) }}>
            This may be a life-threatening emergency
          </H1>
          <Body style={{ color: '#ffd7d8', marginTop: spacing(1.5), fontSize: font.h3, lineHeight: 26 }}>
            Please call your local emergency number (911) immediately. Do not wait
            to book a private transport.
          </Body>

          <Button
            label="📞 Call Emergency Services (911)"
            variant="danger"
            onPress={() => Linking.openURL('tel:911').catch(() => {})}
            style={{ marginTop: spacing(3) }}
          />

          <Card style={{ marginTop: spacing(2), backgroundColor: '#3a1416', borderColor: colors.danger }}>
            <ReasonList reasons={result.reasons} />
          </Card>

          <Muted style={{ marginTop: spacing(3), color: '#e6a9ab' }}>
            Reminder: this is a demo and is not connected to real emergency
            services. The 911 button uses your phone's dialer only.
          </Muted>

          <Button
            label="Back to start"
            variant="outline"
            onPress={() => navigation.navigate('Welcome')}
            style={{ marginTop: spacing(2) }}
          />
        </ScrollView>
      </Screen>
    );
  }

  // ---- SERIOUS / NON-EMERGENCY: proceed to booking ----
  const serious = result.tier === TIERS.SERIOUS;
  const accent = serious ? colors.als : colors.bls;

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <H1>You can book a transport</H1>
        <Muted style={{ marginTop: 4 }}>
          Your answers don't indicate an immediate life-threatening emergency.
        </Muted>

        <Card style={{ marginTop: spacing(2.5), borderColor: accent }}>
          <Pill label={serious ? 'PRIORITY · ALS' : 'STANDARD · BLS'} color={accent} />
          <H2 style={{ marginTop: spacing(1.5) }}>{tierLabel(result.tier)}</H2>
          <Muted style={{ marginTop: 4 }}>
            {serious
              ? 'We’ll dispatch an Advanced Life Support unit with a paramedic crew.'
              : 'We’ll dispatch a Basic Life Support unit for standard transport.'}
          </Muted>
          <ReasonList reasons={result.reasons} />
        </Card>

        <Button
          label="Continue to booking"
          onPress={() => navigation.navigate('Booking')}
          style={{ marginTop: spacing(3) }}
        />
        <Button
          label="Retake triage"
          variant="outline"
          onPress={() => navigation.navigate('Triage')}
          style={{ marginTop: spacing(1.25) }}
        />

        <Muted style={{ marginTop: spacing(2), textAlign: 'center' }}>
          If your condition worsens at any point, call 911.
        </Muted>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing(2.5), paddingBottom: spacing(5) },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing(3) },
  reason: { fontSize: font.small, color: colors.text, lineHeight: 22 },
  criticalBadge: {
    color: '#fff',
    backgroundColor: colors.critical,
    alignSelf: 'flex-start',
    paddingHorizontal: spacing(1.5),
    paddingVertical: 4,
    borderRadius: radius.sm,
    fontWeight: '900',
    fontSize: font.small,
    letterSpacing: 1,
    overflow: 'hidden',
  },
});
