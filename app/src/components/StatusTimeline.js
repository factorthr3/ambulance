// Vertical progress timeline for a job's lifecycle.

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { colors, font, spacing } from '../theme';

// Ordered stages shown to the patient. `dispatched` is folded into the first
// visible step since it's momentary.
const STAGES = [
  { key: 'en_route_to_patient', label: 'On the way to you', aliases: ['dispatched'] },
  { key: 'arrived', label: 'Arrived at pickup' },
  { key: 'en_route_to_hospital', label: 'En route to hospital' },
  { key: 'completed', label: 'Trip complete' },
];

function stageIndex(status) {
  for (let i = 0; i < STAGES.length; i++) {
    if (STAGES[i].key === status || STAGES[i].aliases?.includes(status)) return i;
  }
  return -1;
}

export default function StatusTimeline({ status }) {
  const current = stageIndex(status);
  return (
    <View>
      {STAGES.map((stage, i) => {
        const done = i < current;
        const active = i === current;
        const color = done ? colors.success : active ? colors.primary : colors.border;
        return (
          <View key={stage.key} style={styles.row}>
            <View style={styles.railCol}>
              <View style={[styles.dot, { backgroundColor: color, borderColor: color }]}>
                {done ? <Text style={styles.check}>✓</Text> : null}
              </View>
              {i < STAGES.length - 1 ? (
                <View style={[styles.rail, { backgroundColor: done ? colors.success : colors.border }]} />
              ) : null}
            </View>
            <Text
              style={[
                styles.label,
                { color: active ? colors.text : done ? colors.textMuted : colors.textMuted },
                active && { fontWeight: '800' },
              ]}
            >
              {stage.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  railCol: { alignItems: 'center', width: 28 },
  dot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  check: { color: '#fff', fontSize: 11, fontWeight: '900' },
  rail: { width: 2, flex: 1, minHeight: spacing(3), marginVertical: 2 },
  label: { fontSize: font.body, paddingBottom: spacing(2.5), marginLeft: spacing(1), flexShrink: 1 },
});
