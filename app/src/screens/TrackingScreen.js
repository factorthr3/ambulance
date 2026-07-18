import React, { useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { Screen, Card, Button, H1, H2, Body, Muted, Pill } from '../components/ui';
import MapView from '../components/MapView';
import StatusTimeline from '../components/StatusTimeline';
import { colors, spacing, font } from '../theme';
import { useStore } from '../store';
import { socket, emitAsync } from '../socket';

const HEADLINE = {
  requested: 'Finding a nearby crew…',
  dispatched: 'Crew dispatched',
  en_route_to_patient: 'Ambulance is on the way to you',
  arrived: 'Your ambulance has arrived',
  en_route_to_hospital: 'En route to the hospital',
  completed: 'Trip complete',
  cancelled: 'Trip cancelled',
};

export default function TrackingScreen({ navigation }) {
  const job = useStore((s) => s.activeJob);
  const setActiveJob = useStore((s) => s.setActiveJob);
  const world = useStore((s) => s.world);

  // Live updates for this job.
  useEffect(() => {
    if (!job?.id) return;
    emitAsync('job:subscribe', { jobId: job.id }).catch(() => {});
    function onUpdate(next) {
      if (next.id === job.id) setActiveJob(next);
    }
    socket.on('job:update', onUpdate);
    return () => socket.off('job:update', onUpdate);
  }, [job?.id]);

  // Advance to the receipt when the trip completes.
  useEffect(() => {
    if (job?.status === 'completed') {
      navigation.reset({ index: 0, routes: [{ name: 'TripComplete' }] });
    }
  }, [job?.status]);

  if (!job) {
    return (
      <Screen>
        <View style={styles.center}>
          <Muted>No active trip.</Muted>
          <Button label="Start over" variant="outline" onPress={() => navigation.navigate('Welcome')} style={{ marginTop: spacing(2) }} />
        </View>
      </Screen>
    );
  }

  const enRouteToHospital = job.status === 'en_route_to_hospital';
  const target = enRouteToHospital ? job.destination : job.pickup;

  const markers = [
    { id: 'pickup', lat: job.pickup.lat, lng: job.pickup.lng, kind: 'pickup', label: 'Pickup' },
    { id: 'hosp', lat: job.destination.lat, lng: job.destination.lng, kind: 'hospital', label: job.destination.name.split(' ')[0] },
    { id: 'amb', lat: job.position.lat, lng: job.position.lng, kind: 'ambulance', animate: true, label: job.ambulance.plate },
  ];

  const showRoute = ['dispatched', 'en_route_to_patient', 'en_route_to_hospital'].includes(job.status);

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <Pill
          label={job.level === 'ALS' ? 'PRIORITY · ALS' : 'STANDARD · BLS'}
          color={job.level === 'ALS' ? colors.als : colors.bls}
        />
        <H1 style={{ marginTop: spacing(1) }}>{HEADLINE[job.status] || 'Tracking'}</H1>
        {job.autoDriver ? (
          <Muted style={{ marginTop: 4 }}>Auto-simulated crew (no live driver accepted).</Muted>
        ) : null}

        <MapView
          bounds={world.bounds}
          markers={markers}
          route={showRoute ? { from: job.position, to: target } : null}
          height={300}
          style={{ marginTop: spacing(2) }}
        />

        <Card style={{ marginTop: spacing(2) }}>
          <View style={styles.crewRow}>
            <Text style={{ fontSize: 32 }}>🚑</Text>
            <View style={{ flex: 1 }}>
              <Body style={{ fontWeight: '700' }}>{job.ambulance.name}</Body>
              <Muted>Plate {job.ambulance.plate} · {job.ambulance.level}</Muted>
            </View>
            {job.status === 'en_route_to_patient' ? (
              <View style={{ alignItems: 'flex-end' }}>
                <Muted>ETA</Muted>
                <Body style={{ fontWeight: '800', fontSize: font.h3 }}>{job.etaMinutes} min</Body>
              </View>
            ) : null}
          </View>
        </Card>

        <Card style={{ marginTop: spacing(2) }}>
          <H2 style={{ fontSize: font.h3, marginBottom: spacing(1.5) }}>Trip status</H2>
          <StatusTimeline status={job.status} />
        </Card>

        {job.status !== 'completed' && job.status !== 'cancelled' ? (
          <Button
            label="Cancel trip"
            variant="outline"
            onPress={async () => {
              await emitAsync('job:cancel', { jobId: job.id }).catch(() => {});
              navigation.reset({ index: 0, routes: [{ name: 'Welcome' }] });
            }}
            style={{ marginTop: spacing(2.5) }}
          />
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing(2.5), paddingBottom: spacing(5) },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing(3) },
  crewRow: { flexDirection: 'row', alignItems: 'center', gap: spacing(1.5) },
});
