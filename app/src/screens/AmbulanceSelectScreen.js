import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ScrollView, ActivityIndicator } from 'react-native';
import { Screen, Card, Button, H1, Body, Muted, Pill } from '../components/ui';
import { colors, spacing, font, radius } from '../theme';
import { useStore } from '../store';
import { SERVER_URL } from '../config';
import { TIERS } from '../triage/triageRules';

export default function AmbulanceSelectScreen({ navigation }) {
  const pickup = useStore((s) => s.pickup);
  const destination = useStore((s) => s.destination);
  const triageResult = useStore((s) => s.triageResult);
  const selectedAmbulance = useStore((s) => s.selectedAmbulance);
  const setSelectedAmbulance = useStore((s) => s.setSelectedAmbulance);

  const [ambulances, setAmbulances] = useState(null);
  const [error, setError] = useState(null);

  const recommendedLevel = triageResult?.level; // 'ALS' | 'BLS'
  const tier = triageResult?.tier;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const params = new URLSearchParams({
          pickupLat: String(pickup.lat),
          pickupLng: String(pickup.lng),
          destLat: String(destination.lat),
          destLng: String(destination.lng),
          tier: tier === TIERS.SERIOUS ? 'serious' : 'non_emergency',
        });
        const res = await fetch(`${SERVER_URL}/api/ambulances?${params}`);
        if (!res.ok) throw new Error(`Server responded ${res.status}`);
        const data = await res.json();
        if (!cancelled) setAmbulances(data);
      } catch (e) {
        if (!cancelled) setError(e.message);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <H1>Nearby ambulances</H1>
        <Muted style={{ marginTop: 4 }}>
          {recommendedLevel === 'ALS'
            ? 'Priority units (ALS) are recommended for your triage result.'
            : 'Standard units (BLS) are recommended for your triage result.'}
        </Muted>

        {error ? (
          <Card style={{ marginTop: spacing(2), borderColor: colors.danger }}>
            <Body style={{ color: '#ffb4b6' }}>Couldn’t load ambulances</Body>
            <Muted style={{ marginTop: 4 }}>{error}</Muted>
            <Muted style={{ marginTop: 4 }}>Is the server running on {SERVER_URL}?</Muted>
          </Card>
        ) : null}

        {!ambulances && !error ? (
          <View style={{ marginTop: spacing(4) }}>
            <ActivityIndicator color={colors.primary} />
          </View>
        ) : null}

        {ambulances?.map((amb) => {
          const selected = selectedAmbulance?.id === amb.id;
          const isALS = amb.level === 'ALS';
          const recommended = amb.level === recommendedLevel;
          return (
            <Pressable
              key={amb.id}
              onPress={() => setSelectedAmbulance(amb)}
              style={[styles.card, selected && styles.cardOn]}
            >
              <View style={styles.cardHeader}>
                <Text style={styles.emoji}>🚑</Text>
                <View style={{ flex: 1 }}>
                  <Body style={{ fontWeight: '700' }}>{amb.name}</Body>
                  <Muted>Plate {amb.plate}</Muted>
                </View>
                <Pill
                  label={isALS ? 'ALS' : 'BLS'}
                  color={isALS ? colors.als : colors.bls}
                />
              </View>

              <View style={styles.metrics}>
                <View style={styles.metric}>
                  <Muted>ETA</Muted>
                  <Body style={styles.metricValue}>{amb.etaMinutes} min</Body>
                </View>
                <View style={styles.metric}>
                  <Muted>Est. fare</Muted>
                  <Body style={styles.metricValue}>${amb.price}</Body>
                </View>
                {recommended ? (
                  <View style={[styles.recommend]}>
                    <Text style={styles.recommendText}>✓ Recommended</Text>
                  </View>
                ) : null}
              </View>
            </Pressable>
          );
        })}

        <Button
          label={
            selectedAmbulance
              ? `Continue with ${selectedAmbulance.name.split(' · ')[0]}`
              : 'Select an ambulance'
          }
          onPress={() => navigation.navigate('Payment')}
          disabled={!selectedAmbulance}
          style={{ marginTop: spacing(3) }}
        />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing(2.5), paddingBottom: spacing(5) },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing(2),
    marginTop: spacing(2),
  },
  cardOn: { borderColor: colors.primary, backgroundColor: '#152a44' },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing(1.5) },
  emoji: { fontSize: 28 },
  metrics: { flexDirection: 'row', alignItems: 'center', marginTop: spacing(1.5), gap: spacing(3) },
  metric: {},
  metricValue: { fontSize: font.h3, fontWeight: '800' },
  recommend: {
    marginLeft: 'auto',
    backgroundColor: '#123726',
    borderColor: colors.success,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: spacing(1.25),
    paddingVertical: 4,
  },
  recommendText: { color: colors.success, fontWeight: '800', fontSize: font.tiny },
});
