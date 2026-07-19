import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { Screen, Card, Button, H1, H2, Body, Muted } from '../components/ui';
import StarRating from '../components/StarRating';
import { colors, spacing, font } from '../theme';
import { useStore } from '../store';
import { emitAsync } from '../socket';

export default function TripCompleteScreen({ navigation }) {
  const job = useStore((s) => s.activeJob);
  const resetTrip = useStore((s) => s.resetTrip);
  const [stars, setStars] = useState(job?.rating || 0);
  const [submitted, setSubmitted] = useState(!!job?.rating);

  if (!job) {
    return (
      <Screen>
        <View style={styles.center}>
          <Muted>No completed trip to show.</Muted>
          <Button label="Start over" variant="outline" onPress={() => navigation.navigate('Welcome')} style={{ marginTop: spacing(2) }} />
        </View>
      </Screen>
    );
  }

  const base = job.level === 'ALS' ? 120 : 75;
  const distanceFee = Math.max(0, job.price - base);

  async function submitRating() {
    if (!stars) return;
    await emitAsync('job:rate', { jobId: job.id, stars }).catch(() => {});
    setSubmitted(true);
  }

  function done() {
    resetTrip();
    navigation.reset({ index: 0, routes: [{ name: 'Welcome' }] });
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.big}>✅</Text>
        <H1 style={{ textAlign: 'center' }}>You’ve arrived</H1>
        <Muted style={{ textAlign: 'center', marginTop: 4 }}>
          Delivered to {job.destination.name}
        </Muted>

        <H2 style={styles.section}>Receipt</H2>
        <Card>
          <Row label="Base fare" value={`£${base}`} />
          <Row label="Distance & level" value={`£${distanceFee}`} />
          <View style={styles.divider} />
          <Row label="Total (mock)" value={`£${job.price}`} bold />
          <Muted style={{ marginTop: spacing(1) }}>
            Paid with mock card •••• 4242. No real charge was made.
          </Muted>
        </Card>

        <H2 style={styles.section}>Rate your crew</H2>
        <Card>
          <Muted style={{ textAlign: 'center', marginBottom: spacing(1.5) }}>
            {job.ambulance.name}
          </Muted>
          <StarRating value={stars} onChange={setStars} readOnly={submitted} />
          {submitted ? (
            <Muted style={{ textAlign: 'center', marginTop: spacing(1.5), color: colors.success }}>
              Thanks for your {stars}-star rating!
            </Muted>
          ) : (
            <Button
              label="Submit rating"
              onPress={submitRating}
              disabled={!stars}
              style={{ marginTop: spacing(2) }}
            />
          )}
        </Card>

        <Button label="Done" onPress={done} style={{ marginTop: spacing(3) }} />
      </ScrollView>
    </Screen>
  );
}

function Row({ label, value, bold }) {
  return (
    <View style={styles.row}>
      <Muted>{label}</Muted>
      <Body style={bold && { fontWeight: '800', fontSize: font.h3 }}>{value}</Body>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing(2.5), paddingBottom: spacing(5) },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing(3) },
  big: { fontSize: 56, textAlign: 'center', marginBottom: spacing(1) },
  section: { fontSize: font.h3, marginTop: spacing(3), marginBottom: spacing(1.5) },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6 },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: spacing(1) },
});
