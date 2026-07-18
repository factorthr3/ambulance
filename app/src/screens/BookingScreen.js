import React, { useEffect } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, ScrollView } from 'react-native';
import { Screen, Card, Button, H1, H2, Body, Muted, Pill } from '../components/ui';
import MapView from '../components/MapView';
import { colors, spacing, font, radius } from '../theme';
import { useStore } from '../store';
import { TIERS } from '../triage/triageRules';

export default function BookingScreen({ navigation }) {
  const world = useStore((s) => s.world);
  const pickup = useStore((s) => s.pickup);
  const setPickup = useStore((s) => s.setPickup);
  const destinationId = useStore((s) => s.destinationId);
  const setDestinationId = useStore((s) => s.setDestinationId);
  const triageResult = useStore((s) => s.triageResult);

  const serious = triageResult?.tier === TIERS.SERIOUS;
  const accent = serious ? colors.als : colors.bls;

  // Seed a default pickup pin near the city centre.
  useEffect(() => {
    if (!pickup && world.center) {
      setPickup({ ...world.center, address: 'Current location (tap map to adjust)' });
    }
  }, [world.center]);

  const canContinue = pickup && destinationId;
  const markers = [];
  if (pickup) markers.push({ id: 'pickup', lat: pickup.lat, lng: pickup.lng, kind: 'pickup', label: 'Pickup' });
  const dest = world.hospitals.find((h) => h.id === destinationId);
  if (dest) markers.push({ id: 'dest', lat: dest.lat, lng: dest.lng, kind: 'hospital', label: 'Drop-off' });

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <H1>Book a transport</H1>
        <Pill
          label={serious ? 'PRIORITY · ALS' : 'STANDARD · BLS'}
          color={accent}
        />

        <H2 style={styles.section}>Pickup location</H2>
        <MapView
          bounds={world.bounds}
          markers={markers}
          height={260}
          onPress={(latlng) =>
            setPickup({ ...latlng, address: pickup?.address || 'Dropped pin' })
          }
        />
        <Muted style={{ marginTop: 6 }}>Tap the map to move the pickup pin.</Muted>
        <TextInput
          style={styles.input}
          placeholder="Pickup address / description"
          placeholderTextColor={colors.textMuted}
          value={pickup?.address || ''}
          onChangeText={(t) => setPickup({ ...(pickup || world.center), address: t })}
        />

        <H2 style={styles.section}>Destination hospital</H2>
        {world.hospitals.map((h) => {
          const selected = destinationId === h.id;
          return (
            <Pressable
              key={h.id}
              onPress={() => setDestinationId(h.id)}
              style={[styles.hospital, selected && styles.hospitalOn]}
            >
              <View style={{ flex: 1 }}>
                <Body style={{ fontWeight: '700' }}>{h.name}</Body>
                <Muted>{h.level}</Muted>
              </View>
              <View style={[styles.radio, selected && styles.radioOn]}>
                {selected ? <View style={styles.radioDot} /> : null}
              </View>
            </Pressable>
          );
        })}

        <Button
          label="Find nearby ambulances"
          onPress={() => navigation.navigate('AmbulanceSelect')}
          disabled={!canContinue}
          style={{ marginTop: spacing(3) }}
        />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing(2.5), paddingBottom: spacing(5) },
  section: { fontSize: font.h3, marginTop: spacing(3), marginBottom: spacing(1.5) },
  input: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing(1.5),
    paddingVertical: spacing(1.5),
    color: colors.text,
    fontSize: font.body,
    marginTop: spacing(1.5),
  },
  hospital: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: spacing(1.75),
    marginBottom: spacing(1),
    backgroundColor: colors.surface,
  },
  hospitalOn: { borderColor: colors.primary, backgroundColor: '#152a44' },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { borderColor: colors.primary },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
});
