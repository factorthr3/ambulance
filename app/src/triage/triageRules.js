// Triage scoring — the most safety-sensitive part of the demo.
//
// Pure functions only: given the user's answers and the questionnaire, produce a
// tier. No UI, no network, no side effects — so the rules are easy to unit-test
// and review in isolation.
//
// Tiers:
//   CRITICAL      -> possible life-threatening emergency. The app HARD-STOPS and
//                    tells the user to call emergency services. No booking.
//   SERIOUS       -> book, dispatch a priority ALS (Advanced Life Support) unit.
//   NON_EMERGENCY -> book, dispatch a standard BLS (Basic Life Support) unit.
//
// Logic:
//   1. If ANY answer is flagged `critical`, the result is CRITICAL. Full stop —
//      red flags are never averaged away by mild answers elsewhere.
//   2. Otherwise sum the `points` from each answer (plus a pain-scale weight).
//      A total at or above SERIOUS_THRESHOLD is SERIOUS, else NON_EMERGENCY.

export const TIERS = {
  CRITICAL: 'critical',
  SERIOUS: 'serious',
  NON_EMERGENCY: 'non_emergency',
};

export const LEVELS = {
  ALS: 'ALS', // Advanced Life Support (priority)
  BLS: 'BLS', // Basic Life Support (standard)
};

// Total non-critical points needed to escalate to a priority (ALS) response.
export const SERIOUS_THRESHOLD = 3;

// Pain (0–10) contributes points but is never critical on its own.
function painPoints(level) {
  if (level >= 8) return 3;
  if (level >= 5) return 1;
  return 0;
}

/**
 * @param {Record<string, any>} answers  map of questionId -> selected value
 * @param {Array} questions              the TRIAGE_QUESTIONS definition
 * @returns {{ tier, level, score, critical, reasons }}
 */
export function scoreTriage(answers, questions) {
  let score = 0;
  let critical = false;
  const reasons = [];

  for (const q of questions) {
    const answer = answers[q.id];

    if (q.type === 'scale') {
      if (typeof answer === 'number') {
        const pts = painPoints(answer);
        if (pts > 0) {
          score += pts;
          reasons.push(`Reported pain level ${answer}/10`);
        }
      }
      continue;
    }

    if (q.type === 'text' || answer == null) continue;

    const option = q.options?.find((o) => o.value === answer);
    if (!option) continue;

    if (option.critical) {
      critical = true;
      reasons.push(option.label);
    } else if (option.points > 0) {
      score += option.points;
      reasons.push(option.label);
    }
  }

  let tier;
  let level;
  if (critical) {
    tier = TIERS.CRITICAL;
    level = null; // no unit is dispatched on the critical path
  } else if (score >= SERIOUS_THRESHOLD) {
    tier = TIERS.SERIOUS;
    level = LEVELS.ALS;
  } else {
    tier = TIERS.NON_EMERGENCY;
    level = LEVELS.BLS;
  }

  return { tier, level, score, critical, reasons };
}

/** Human-readable label for a tier. */
export function tierLabel(tier) {
  switch (tier) {
    case TIERS.CRITICAL:
      return 'Critical';
    case TIERS.SERIOUS:
      return 'Serious — priority (ALS)';
    case TIERS.NON_EMERGENCY:
      return 'Non-emergency — standard (BLS)';
    default:
      return 'Unknown';
  }
}

/** True when the questionnaire is complete enough to score. */
export function isTriageComplete(answers, questions) {
  return questions.every((q) => q.optional || answers[q.id] != null);
}
