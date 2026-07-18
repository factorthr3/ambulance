import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { Screen, Card, Button, H1, H2, Body, Muted, Pill } from '../components/ui';
import MapView from '../components/MapView';
import StatusTimeline from '../components/StatusTimeline';
import { colors, spacing, font } from '../theme';
import { useStore } from '../store';
import { socket, emitAsync } from '../socket';

export default function DriverScreen({ navigation }) {
  const world = useStore((s) => s.world);
  const [requests, setRequests] = useState([]); // pending 'requested' jobs
  const [active, setActive] = useState(null); // the job this driver accepted
  const [acceptedId, setAcceptedId] = useState(null);

  useEffect(() => {
    socket.emit('driver:subscribe');

    function onNew(job) {
      setRequests((rs) => (rs.some((r) => r.id === job.id) ? rs : [...rs, job]));
    }
    function onRemoved({ id }) {
      setRequests((rs) => rs.filter((r) => r.id !== id));
    }
    function onUpdate(job) {
      // Keep the pending queue in sync.
      setRequests((rs) =>
        job.status === 'requested'
          ? rs.map((r) => (r.id === job.id ? job : r))
          : rs.filter((r) => r.id !== job.id)
      );
      // Keep our accepted job live.
      setAcceptedId((cur) => {
        if (cur && job.id === cur) setActive(job);
        return cur;
      });
    }

    socket.on('job:new', onNew);
    socket.on('job:removed', onRemoved);
    socket.on('job:update', onUpdate);
    return () => {
      socket.off('job:new', onNew);
      socket.off('job:removed', onRemoved);
      socket.off('job:update', onUpdate);
    };
  }, []);

  async function accept(job) {
    try {
      const res = await emitAsync('job:accept', { jobId: job.id });
      setAcceptedId(job.id);
      setActive(res.job);
      setRequests((rs) => rs.filter((r) => r.id !== job.id));
    } catch (e) {
      // Job may have been taken by the auto-driver fallback.
      setRequests((rs) => rs.filter((r) => r.id !== job.id));
    }
  }

  async function decline(job) {
    setRequests((rs) => rs.filter((r) => r.id !== job.id));
    await emitAsync('job:decline', { jobId: job.id }).catch(() => {});
  }

  async function advance() {
    await emitAsync('job:advance', { jobId: active.id }).catch(() => {});
  }

  function finishActive() {
    setActive(null);
    setAcceptedId(null);
  }

  // ---- Active job view (driver has accepted a job) ----
  if (active && active.status !== 'cancelled') {
    const target = active.status === 'en_route_to_hospital' ? active.destination : active.pickup;
    const markers = [
      { id: 'pickup', lat: active.pickup.lat, lng: active.pickup.lng, kind: 'pickup', label: 'Patient' },
      { id: 'hosp', lat: active.destination.lat, lng: active.destination.lng, kind: 'hospital', label: 'Hospital' },
      { id: 'amb', lat: active.position.lat, lng: active.position.lng, kind: 'ambulance', animate: true, label: 'You' },
    ];
    const showRoute = ['dispatched', 'en_route_to_patient', 'en_route_to_hospital'].includes(active.status);

    return (
      <Screen>
        <ScrollView contentContainerStyle={styles.content}>
          <H1>Active job</H1>
          <Muted style={{ marginTop: 4 }}>
            Patient: {active.patient?.name} · {active.triageTier === 'serious' ? 'Priority (ALS)' : 'Standard (BLS)'}
          </Muted>

          <MapView
            bounds={world.bounds}
            markers={markers}
            route={showRoute ? { from: active.position, to: target } : null}
            height={280}
            style={{ marginTop: spacing(2) }}
          />

          <Card style={{ marginTop: spacing(2) }}>
            <StatusTimeline status={active.status} />
          </Card>

          {/* Manual status advancement */}
          <View style={{ marginTop: spacing(2) }}>
            {(active.status === 'dispatched' || active.status === 'en_route_to_patient') && (
              <Muted style={styles.hint}>Driving to patient — arrival is marked automatically on reaching the pickup.</Muted>
            )}
            {active.status === 'arrived' && (
              <Button label="Patient picked up — depart to hospital" variant="success" onPress={advance} />
            )}
            {active.status === 'en_route_to_hospital' && !active.arrivedAtDestination && (
              <Muted style={styles.hint}>Driving to hospital…</Muted>
            )}
            {active.status === 'en_route_to_hospital' && active.arrivedAtDestination && (
              <Button label="Arrived — complete trip" variant="success" onPress={advance} />
            )}
            {active.status === 'completed' && (
              <>
                <Card style={{ borderColor: colors.success }}>
                  <Body style={{ fontWeight: '700', color: colors.success }}>Trip completed ✓</Body>
                  {active.rating ? (
                    <Muted style={{ marginTop: 4 }}>Patient rated you {active.rating}★</Muted>
                  ) : (
                    <Muted style={{ marginTop: 4 }}>Awaiting patient rating…</Muted>
                  )}
                </Card>
                <Button label="Back to job queue" variant="outline" onPress={finishActive} style={{ marginTop: spacing(2) }} />
              </>
            )}
          </View>
        </ScrollView>
      </Screen>
    );
  }

  // ---- Job queue ----
  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <H1>Driver · Job queue</H1>
        <Muted style={{ marginTop: 4 }}>
          Incoming requests appear here in real time. Accept one to start driving.
        </Muted>

        {requests.length === 0 ? (
          <Card style={{ marginTop: spacing(3), alignItems: 'center', paddingVertical: spacing(4) }}>
            <Text style={{ fontSize: 40 }}>📭</Text>
            <Muted style={{ marginTop: spacing(1), textAlign: 'center' }}>
              No pending requests. Book a trip from a patient session to see one
              here. (Unclaimed requests auto-dispatch after ~8s.)
            </Muted>
          </Card>
        ) : (
          requests.map((job) => (
            <Card key={job.id} style={{ marginTop: spacing(2) }}>
              <View style={styles.reqHeader}>
                <View style={{ flex: 1 }}>
                  <Body style={{ fontWeight: '700' }}>{job.patient?.name || 'Patient'}</Body>
                  <Muted>{job.pickup?.address || 'Pickup pin'}</Muted>
                  <Muted>→ {job.destination?.name}</Muted>
                </View>
                <Pill
                  label={job.triageTier === 'serious' ? 'ALS' : 'BLS'}
                  color={job.triageTier === 'serious' ? colors.als : colors.bls}
                />
              </View>
              <View style={{ flexDirection: 'row', gap: spacing(1.5), marginTop: spacing(2) }}>
                <Button label="Decline" variant="outline" onPress={() => decline(job)} style={{ flex: 1 }} />
                <Button label="Accept" variant="success" onPress={() => accept(job)} style={{ flex: 1 }} />
              </View>
            </Card>
          ))
        )}

        <Button
          label="Exit driver mode"
          variant="outline"
          onPress={() => navigation.navigate('Welcome')}
          style={{ marginTop: spacing(3) }}
        />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing(2.5), paddingBottom: spacing(5) },
  reqHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing(1.5) },
  hint: { textAlign: 'center', fontStyle: 'italic' },
});
