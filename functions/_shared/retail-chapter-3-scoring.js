const ANSWER_KEY = Object.freeze({
  matching: Object.freeze([
    { id: "m1", correct: "B" },
    { id: "m2", correct: "E" },
    { id: "m3", correct: "C" },
    { id: "m4", correct: "A" },
    { id: "m5", correct: "F" },
    { id: "m6", correct: "D" }
  ]),
  gapFill: Object.freeze([
    { id: "g1", correct: "fuel-to-shop conversion" },
    { id: "g2", correct: "SOPs" },
    { id: "g3", correct: "seasonal attrition" },
    { id: "g4", correct: "basket size" },
    { id: "g5", correct: "wet stock" },
    { id: "g6", correct: "HSSE" }
  ]),
  upgrades: Object.freeze([
    { id: "u1", correct: "1" },
    { id: "u2", correct: "2" },
    { id: "u3", correct: "0" }
  ]),
  scenarios: Object.freeze([
    { id: "s1", correct: "1" },
    { id: "s2", correct: "0" },
    { id: "s3", correct: "2" }
  ])
});

const GROUPS = Object.freeze(Object.keys(ANSWER_KEY));
const MATCHING_OPTIONS = new Set(["", "A", "B", "C", "D", "E", "F"]);
const GAP_OPTIONS = new Set([
  "",
  "basket size",
  "fuel-to-shop conversion",
  "HSSE",
  "seasonal attrition",
  "SOPs",
  "wet stock"
]);
const RADIO_OPTIONS = new Set(["0", "1", "2"]);
const MAXIMUM = 18;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateSelection(group, selected) {
  if (group === "upgrades" || group === "scenarios") {
    return selected === null || (typeof selected === "string" && RADIO_OPTIONS.has(selected));
  }
  if (typeof selected !== "string") return false;
  return (group === "matching" ? MATCHING_OPTIONS : GAP_OPTIONS).has(selected);
}

/**
 * Rebuilds the Chapter 3 result from learner selections and the server-owned
 * answer key. Browser-supplied scores, correctness flags, prompts and options
 * are deliberately ignored.
 */
export function gradeRetailChapter3Answers(answers) {
  if (!isRecord(answers) || GROUPS.some(group => !Object.hasOwn(answers, group)) ||
      Object.keys(answers).some(group => !GROUPS.includes(group))) {
    throw new TypeError("The Chapter 3 answer groups are invalid.");
  }

  const normalised = {};
  const breakdown = {};
  let score = 0;

  for (const group of GROUPS) {
    const submitted = answers[group];
    const key = ANSWER_KEY[group];
    if (!Array.isArray(submitted) || submitted.length !== key.length) {
      throw new TypeError("The Chapter 3 answer count is invalid.");
    }

    normalised[group] = submitted.map((item, index) => {
      if (!isRecord(item) || item.id !== key[index].id ||
          !validateSelection(group, item.selected)) {
        throw new TypeError("A Chapter 3 answer is invalid.");
      }
      const isCorrect = item.selected === key[index].correct;
      if (isCorrect) score += 1;
      return {
        id: key[index].id,
        selected: item.selected,
        correct: key[index].correct,
        isCorrect
      };
    });

    breakdown[group] = normalised[group].filter(item => item.isCorrect).length;
  }

  return { answers: normalised, score, maximum: MAXIMUM, breakdown };
}
