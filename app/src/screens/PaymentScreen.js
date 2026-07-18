import React, { useState } from 'react';
import { View, Text, TextInput, StyleSheet, ScrollView } from 'react-native';
import { Screen, Card, Button, H1, H2, Body, Muted, Pill } from '../components/ui';
import { colors, spacing, font, radius } from '../theme';
import { useStore } from '../store';
import { emitAsync } from '../socket';

export default function PaymentScreen({ navigation }) {
  const user = useStore((s) => s.user);
  const pickup = useStore((s) => s.pickup);
  const destinationId = useStore((s) => s.destinationId);
  const world = useStore((s) => s.world);
  const ambulance = useStore((s) => s.selectedAmbulance);
  const triageResult = useStore((s) => s.triageResult);
  const setActiveJob = useStore((s) => s.setActiveJob);

  const [card, setCard] = useState('4242 4242 4242 4242');
  const [exp, setExp] = useState('12/28');
  const [cvc, setCvc] = useState('123');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const dest = world.hospitals.find((h) => h.id === destinationId);

  async function pay() {
    setSubmitting(true);
    setError(null);
    try {
      const { job } = await emitAsync('booking:create', {
        patient: user,
        pickup,
        destinationId,
        ambulanceId: ambulance.id,
        triageTier: triageResult.tier,
        level: triageResult.level,
      });
      setActiveJob(job);
      navigation.reset({ index: 0, routes: [{ name: 'Tracking' }] });
    } catch (e) {
      setError(e.message);
      setSubmitting(false);
    }
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <H1>Confirm & pay</H1>

        <Card style={{ marginTop: spacing(2) }}>
          <Row label="Ambulance" value={ambulance?.name} />
          <Row label="Level" value={ambulance?.level === 'ALS' ? 'Advanced Life Support' : 'Basic Life Support'} />
          <Row label="ETA to you" value={`${ambulance?.etaMinutes} min`} />
          <Row label="Destination" value={dest?.name} />
          <View style={styles.divider} />
          <Row label="Total (mock)" value={`$${ambulance?.price}`} bold />
        </Card>

        <H2 style={styles.section}>Payment details</H2>
        <Card>
          <Body style={styles.fieldLabel}>Card number</Body>
          <TextInput style={styles.input} value={card} onChangeText={setCard} keyboardType="number-pad" />
          <View style={{ flexDirection: 'row', gap: spacing(1.5), marginTop: spacing(1.5) }}>
            <View style={{ flex: 1 }}>
              <Body style={styles.fieldLabel}>Expiry</Body>
              <TextInput style={styles.input} value={exp} onChangeText={setExp} />
            </View>
            <View style={{ flex: 1 }}>
              <Body style={styles.fieldLabel}>CVC</Body>
              <TextInput style={styles.input} value={cvc} onChangeText={setCvc} keyboardType="number-pad" />
            </View>
          </View>
          <Muted style={{ marginTop: spacing(1.5) }}>
            🔒 Mock payment — no card is charged and nothing is stored. This always
            “succeeds”.
          </Muted>
        </Card>

        {error ? (
          <Card style={{ marginTop: spacing(2), borderColor: colors.danger }}>
            <Body style={{ color: '#ffb4b6' }}>Booking failed</Body>
            <Muted style={{ marginTop: 4 }}>{error}</Muted>
          </Card>
        ) : null}

        <Button
          label={`Pay $${ambulance?.price} & dispatch`}
          onPress={pay}
          loading={submitting}
          style={{ marginTop: spacing(3) }}
        />
      </ScrollView>
    </Screen>
  );
}

function Row({ label, value, bold }) {
  return (
    <View style={styles.row}>
      <Muted>{label}</Muted>
      <Body style={[{ flexShrink: 1, textAlign: 'right' }, bold && { fontWeight: '800', fontSize: font.h3 }]}>
        {value}
      </Body>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing(2.5), paddingBottom: spacing(5) },
  section: { fontSize: font.h3, marginTop: spacing(3), marginBottom: spacing(1.5) },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6, gap: spacing(2) },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: spacing(1) },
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
