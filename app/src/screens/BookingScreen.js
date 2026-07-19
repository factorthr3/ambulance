import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { Screen, Card, Button, H1, H2, Body, Muted, Pill } from '../components/ui';
import MapView from '../components/MapView';
import { colors, spacing, font, radius } from '../theme';
import { useStore } from '../store';
import { SERVER_URL } from '../config';
import { searchAddresses, resolveAddressId, reverseGeocode } from '../geocode';
import { TIERS } from '../triage/triageRules';

export default function BookingScreen({ navigation }) {
  const world = useStore((s) => s.world);
  const pickup = useStore((s) => s.pickup);
  const setPickup = useStore((s) => s.setPickup);
  const destination = useStore((s) => s.destination);
  const setDestination = useStore((s) => s.setDestination);
  const triageResult = useStore((s) => s.triageResult);

  const serious = triageResult?.tier === TIERS.SERIOUS;
  const accent = serious ? colors.als : colors.bls;

  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [searchNote, setSearchNote] = useState(null);
  const [searching, setSearching] = useState(false);
  const [hospitals, setHospitals] = useState([]);
  const [loadingHospitals, setLoadingHospitals] = useState(false);
  const debounceRef = useRef(null);

  // Seed a default London pickup so the map + hospitals have something to show.
  useEffect(() => {
    if (!pickup && world.center) {
      setPickup({ ...world.center, address: 'Central London (search or tap map to change)' });
    }
  }, [world.center]);

  // Debounced UK address autocomplete.
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (query.trim().length < 3) {
      setSuggestions([]);
      setSearchNote(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    debounceRef.current = setTimeout(async () => {
      try {
        const { suggestions: results, note } = await searchAddresses(query);
        setSuggestions(results);
        setSearchNote(note || null);
      } catch {
        setSuggestions([]);
        setSearchNote(null);
      } finally {
        setSearching(false);
      }
    }, 450);
    return () => debounceRef.current && clearTimeout(debounceRef.current);
  }, [query]);

  // Fetch nearby mock hospitals whenever the pickup moves.
  useEffect(() => {
    if (!pickup) return;
    let cancelled = false;
    setLoadingHospitals(true);
    fetch(`${SERVER_URL}/api/hospitals?lat=${pickup.lat}&lng=${pickup.lng}`)
      .then((r) => r.json())
      .then((list) => {
        if (cancelled) return;
        setHospitals(list);
        // Keep a valid destination selected as the pickup changes.
        if (!list.find((h) => h.id === destination?.id)) setDestination(null);
      })
      .catch(() => !cancelled && setHospitals([]))
      .finally(() => !cancelled && setLoadingHospitals(false));
    return () => {
      cancelled = true;
    };
  }, [pickup?.lat, pickup?.lng]);

  async function selectSuggestion(s) {
    setQuery('');
    setSuggestions([]);
    setSearchNote(null);
    // getAddress.io house-level results carry an id but no coordinates — resolve
    // them on selection.
    if (s.addressId && (s.lat == null || s.lng == null)) {
      setPickup({ lat: pickup?.lat ?? world.center?.lat, lng: pickup?.lng ?? world.center?.lng, address: `${s.label} (locating…)` });
      try {
        const { lat, lng } = await resolveAddressId(s.addressId);
        setPickup({ lat, lng, address: s.label });
      } catch {
        setSearchNote('Could not fetch coordinates for that address.');
      }
      return;
    }
    setPickup({ lat: s.lat, lng: s.lng, address: s.label });
  }

  async function onMapPress(latlng) {
    setPickup({ ...latlng, address: 'Locating…' });
    const label = await reverseGeocode(latlng.lat, latlng.lng);
    setPickup({ ...latlng, address: label || 'Dropped pin' });
  }

  const markers = [];
  if (pickup) markers.push({ id: 'pickup', lat: pickup.lat, lng: pickup.lng, kind: 'pickup', label: 'Pickup' });
  if (destination)
    markers.push({ id: 'dest', lat: destination.lat, lng: destination.lng, kind: 'hospital', label: 'Drop-off' });

  const canContinue = pickup && destination;

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <H1>Book a transport</H1>
        <Pill label={serious ? 'PRIORITY · ALS' : 'STANDARD · BLS'} color={accent} />

        <H2 style={styles.section}>Pickup address</H2>
        <TextInput
          style={styles.input}
          placeholder="Search a UK address or postcode…"
          placeholderTextColor={colors.textMuted}
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
        />
        {searching ? <Muted style={{ marginTop: 6 }}>Searching…</Muted> : null}
        {searchNote ? (
          <Muted style={{ marginTop: 6, color: colors.warning }}>{searchNote}</Muted>
        ) : null}
        {suggestions.length > 0 ? (
          <View style={styles.suggestBox}>
            {suggestions.map((s, i) => (
              <Pressable
                key={i}
                onPress={() => selectSuggestion(s)}
                style={[styles.suggestRow, i < suggestions.length - 1 && styles.suggestDivider]}
              >
                <Text style={styles.suggestText} numberOfLines={2}>
                  📍 {s.label}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        {pickup ? (
          <Card style={{ marginTop: spacing(1.5), paddingVertical: spacing(1.25) }}>
            <Muted>Selected pickup</Muted>
            <Body numberOfLines={2} style={{ marginTop: 2 }}>{pickup.address}</Body>
          </Card>
        ) : null}

        <MapView
          bounds={world.bounds}
          markers={markers}
          height={280}
          onPress={onMapPress}
          style={{ marginTop: spacing(2) }}
        />
        <Muted style={{ marginTop: 6 }}>Tap the map to drop the pickup pin anywhere.</Muted>

        <H2 style={styles.section}>Destination hospital</H2>
        {loadingHospitals ? (
          <ActivityIndicator color={colors.primary} style={{ marginTop: spacing(1) }} />
        ) : (
          hospitals.map((h) => {
            const selected = destination?.id === h.id;
            return (
              <Pressable
                key={h.id}
                onPress={() => setDestination(h)}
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
          })
        )}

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
  },
  suggestBox: {
    marginTop: spacing(1),
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  suggestRow: { padding: spacing(1.5) },
  suggestDivider: { borderBottomWidth: 1, borderBottomColor: colors.border },
  suggestText: { color: colors.text, fontSize: font.small, lineHeight: 19 },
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
