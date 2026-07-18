// Triage questionnaire definition.
//
// This file is intentionally DATA ONLY. Each answer option carries the scoring
// metadata used by triageRules.js:
//   - `critical: true`  -> an immediate red flag (life-threatening emergency)
//   - `points: number`  -> weight added toward the serious/non-emergency cutoff
//
// Keeping the questionnaire and the rule weights here (and the pure scoring
// logic in triageRules.js) makes the safety-sensitive behaviour easy to review
// and adjust without touching UI code.

export const TRIAGE_QUESTIONS = [
  {
    id: 'consciousness',
    text: 'Is the patient awake and responsive?',
    type: 'single',
    options: [
      { value: 'alert', label: 'Yes — fully alert', points: 0 },
      { value: 'confused', label: 'Drowsy, confused, or hard to wake', points: 3 },
      { value: 'unresponsive', label: 'No — unresponsive', critical: true },
    ],
  },
  {
    id: 'breathing',
    text: 'How is the patient breathing?',
    type: 'single',
    options: [
      { value: 'normal', label: 'Normally', points: 0 },
      { value: 'labored', label: 'Struggling / short of breath', points: 3 },
      { value: 'not_breathing', label: 'Not breathing or gasping', critical: true },
    ],
  },
  {
    id: 'bleeding',
    text: 'Is there severe or uncontrolled bleeding?',
    type: 'single',
    options: [
      { value: 'none', label: 'No', points: 0 },
      { value: 'controlled', label: 'Some bleeding, but controlled', points: 2 },
      { value: 'severe', label: 'Yes — heavy / uncontrolled', critical: true },
    ],
  },
  {
    id: 'chest_pain',
    text: 'Any chest pain or pressure?',
    type: 'single',
    options: [
      { value: 'none', label: 'None', points: 0 },
      { value: 'mild', label: 'Mild or brief', points: 2 },
      { value: 'severe', label: 'Severe, crushing, or spreading to arm/jaw', critical: true },
    ],
  },
  {
    id: 'stroke',
    text: 'Any signs of stroke — face drooping, arm weakness, or slurred speech?',
    type: 'single',
    options: [
      { value: 'no', label: 'No', points: 0 },
      { value: 'yes', label: 'Yes, one or more', critical: true },
    ],
  },
  {
    id: 'mechanism',
    text: 'What caused the need for transport?',
    type: 'single',
    options: [
      { value: 'medical_minor', label: 'Minor illness or scheduled transport', points: 0 },
      { value: 'moderate', label: 'Moderate injury or worsening illness', points: 2 },
      { value: 'major', label: 'Major fall, collision, or high-impact injury', points: 3 },
    ],
  },
  {
    id: 'pain',
    text: 'Current pain level',
    type: 'scale',
    min: 0,
    max: 10,
    // Scored in triageRules.js: higher pain adds points but is never critical
    // on its own.
  },
  {
    id: 'notes',
    text: 'Anything else the crew should know? (optional)',
    type: 'text',
    optional: true,
  },
];
