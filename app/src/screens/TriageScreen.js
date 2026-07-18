import React from 'react';
import { View, Text, Pressable, TextInput, StyleSheet, ScrollView } from 'react-native';
import { Screen, Card, Button, H1, H2, Body, Muted } from '../components/ui';
import { colors, radius, spacing, font } from '../theme';
import { useStore } from '../store';
import { TRIAGE_QUESTIONS } from '../triage/questions';
import { scoreTriage, isTriageComplete } from '../triage/triageRules';

function SingleChoice({ question, value, onSelect }) {
  return (
    <View>
      {question.options.map((opt) => {
        const selected = value === opt.value;
        return (
          <Pressable
            key={opt.value}
            onPress={() => onSelect(opt.value)}
            style={[styles.option, selected && styles.optionSelected]}
          >
            <View style={[styles.check, selected && styles.checkOn]}>
              {selected ? <Text style={styles.checkMark}>✓</Text> : null}
            </View>
            <Text style={[styles.optionText, selected && { fontWeight: '700' }]}>
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function PainScale({ value, onSelect }) {
  return (
    <View style={styles.scaleRow}>
      {Array.from({ length: 11 }, (_, n) => {
        const selected = value === n;
        return (
          <Pressable
            key={n}
            onPress={() => onSelect(n)}
            style={[styles.scaleCell, selected && styles.scaleCellOn]}
          >
            <Text style={[styles.scaleText, selected && { color: '#fff', fontWeight: '800' }]}>
              {n}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export default function TriageScreen({ navigation }) {
  const answers = useStore((s) => s.triageAnswers);
  const setTriageAnswer = useStore((s) => s.setTriageAnswer);
  const setTriageResult = useStore((s) => s.setTriageResult);

  const complete = isTriageComplete(answers, TRIAGE_QUESTIONS);

  function onSubmit() {
    const result = scoreTriage(answers, TRIAGE_QUESTIONS);
    setTriageResult(result);
    navigation.navigate('TriageResult');
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <H1>Quick triage</H1>
        <Muted style={{ marginTop: 4, marginBottom: spacing(2) }}>
          A few questions so we can screen for a true emergency and send the right
          level of unit. This is not a medical diagnosis.
        </Muted>

        {TRIAGE_QUESTIONS.map((q) => (
          <Card key={q.id} style={{ marginBottom: spacing(2) }}>
            <H2 style={{ fontSize: font.h3, marginBottom: spacing(1.5) }}>{q.text}</H2>

            {q.type === 'single' && (
              <SingleChoice
                question={q}
                value={answers[q.id]}
                onSelect={(v) => setTriageAnswer(q.id, v)}
              />
            )}

            {q.type === 'scale' && (
              <>
                <PainScale
                  value={answers[q.id]}
                  onSelect={(v) => setTriageAnswer(q.id, v)}
                />
                <View style={styles.scaleLegend}>
                  <Muted>0 · none</Muted>
                  <Muted>10 · worst</Muted>
                </View>
              </>
            )}

            {q.type === 'text' && (
              <TextInput
                style={styles.textInput}
                placeholder="Optional notes…"
                placeholderTextColor={colors.textMuted}
                value={answers[q.id] || ''}
                onChangeText={(v) => setTriageAnswer(q.id, v)}
                multiline
              />
            )}
          </Card>
        ))}

        <Button
          label={complete ? 'See recommendation' : 'Answer all questions to continue'}
          onPress={onSubmit}
          disabled={!complete}
        />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing(2.5), paddingBottom: spacing(5) },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: spacing(1.5),
    marginBottom: spacing(1),
    backgroundColor: colors.surfaceAlt,
  },
  optionSelected: { borderColor: colors.primary, backgroundColor: '#183153' },
  check: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: colors.border,
    marginRight: spacing(1.5),
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  checkMark: { color: '#fff', fontSize: 12, fontWeight: '900' },
  optionText: { color: colors.text, fontSize: font.body, flexShrink: 1 },
  scaleRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  scaleCell: {
    width: 38,
    height: 40,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scaleCellOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  scaleText: { color: colors.text, fontSize: font.body },
  scaleLegend: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing(1) },
  textInput: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: spacing(1.5),
    color: colors.text,
    fontSize: font.body,
    minHeight: 70,
    textAlignVertical: 'top',
  },
});
