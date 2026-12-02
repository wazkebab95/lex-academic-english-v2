const ANSWER_KEY = Object.freeze({
  matching: Object.freeze([
    { id: "m1", term: "1. COCO Model", correct: "B" },
    { id: "m2", term: "2. Cross-Merchandising", correct: "E" },
    { id: "m3", term: "3. Drive-Off (Bilking)", correct: "C" },
    { id: "m4", term: "4. Loss Leader", correct: "A" },
    { id: "m5", term: "5. Premium Penetration", correct: "F" },
    { id: "m6", term: "6. Standard Operating Procedures", correct: "D" }
  ]),
  gapFill: Object.freeze([
    { id: "g1", prompt: "1. Although petrol volumes remain steady, our low [blank] indicates that drivers are paying at the pump and leaving without entering the store.", correct: "fuel-to-shop conversion" },
    { id: "g2", prompt: "2. When managing two stations with contrasting shift cultures, the territory manager must enforce unified [blank] so customer standards remain identical.", correct: "SOPs" },
    { id: "g3", prompt: "3. High [blank] among blue-collar forecourt attendants makes it essential to cross-train permanent staff before summer begins.", correct: "seasonal attrition" },
    { id: "g4", prompt: "4. Bundling a fresh coffee with a V-Power refuel is an effective tactic to increase overall [blank].", correct: "basket size" },
    { id: "g5", prompt: "5. Discrepancies in underground tank readings require an immediate [blank] reconciliation audit.", correct: "wet stock" },
    { id: "g6", prompt: "6. Regardless of commercial targets, [blank] protocols always take precedence over sales volume.", correct: "HSSE" }
  ]),
  upgrades: Object.freeze([
    {
      id: "u1",
      prompt: "Raw note: 'You make 1,000 procedures with Team X, and Team Y is different.'",
      correct: "1",
      choices: Object.freeze([
        "Team X follows all rules properly, whereas Team Y does whatever they want during their shifts.",
        "There is a lack of operational standardisation between Site X and Site Y; while Site X adheres strictly to corporate SOPs, Site Y relies on informal habits, creating service inconsistency.",
        "We need to tell Team Y to stop making their own procedures and copy Team X immediately."
      ])
    },
    {
      id: "u2",
      prompt: "Raw note: 'Many campaign: if you buy X, you get X. More promotions can be parallel to your campaign.'",
      correct: "2",
      choices: Object.freeze([
        "If customers buy fuel, we can give them free items and run lots of extra discounts at the same time.",
        "Parallel campaigns are good because customers like getting free things when they buy petrol.",
        "We should deploy targeted cross-promotional bundling—linking premium fuel purchases with high-margin convenience items—to boost footfall and optimise our overall margin mix."
      ])
    },
    {
      id: "u3",
      prompt: "Raw note: 'Bonus can be allocated differently.'",
      correct: "0",
      choices: Object.freeze([
        "Replacing flat attendance payouts with a variable, KPI-linked incentive structure will drive individual accountability around upselling and zero-incident safety compliance.",
        "Instead of giving everyone the same bonus money, we can split it differently each month.",
        "Bonuses should be changed so workers stay loyal and do not leave for another job."
      ])
    }
  ]),
  scenarios: Object.freeze([
    {
      id: "s1",
      prompt: "Scenario 1 (Night-Shift Staffing): Female convenience store staff report feeling unsafe working alone on overnight shifts at a suburban station. What is your immediate managerial action?",
      correct: "1",
      explanation: "Correct: Under Shell's HSSE and duty-of-care standards, lone-working risks must be eliminated immediately via double-staffing, secure night-pay hatches, and safe transport—never by cutting corners on safety.",
      choices: Object.freeze([
        "Offer a 15% night-shift cash bonus to encourage female staff to continue working solo shifts.",
        "Eliminate solo overnight shifts by pairing staff, enforcing locked-door night-pay window protocols after midnight, and arranging employer-funded safe transport.",
        "Keep solo shifts unchanged on weekdays and only add a second attendant on busy Friday nights."
      ])
    },
    {
      id: "s2",
      prompt: "Scenario 2 (Multi-Site Turnaround Priority): You review 6 reports across 3 shops: Shop 1 has an unlogged fuel spill hazard on the forecourt; Shop 2 has low coffee conversion; Shop 3 has messy shelf merchandising. Which action comes first?",
      correct: "0",
      explanation: "Correct: HSSE hazards (such as an unlogged forecourt spill) always take absolute priority over commercial conversion or visual merchandising.",
      choices: Object.freeze([
        "Halt operations in the affected lane at Shop 1 immediately to contain the spill and complete an HSSE incident audit before addressing commercial KPIs at Shops 2 and 3.",
        "Launch a coffee-and-fuel bundle at Shop 2 first because convenience margins generate the highest net profit.",
        "Reorganise the promotional displays at Shop 3 so all three stores look uniform before the regional director visits."
      ])
    },
    {
      id: "s3",
      prompt: "Scenario 3 (Blue-Collar Retention Under Budget Caps): Head office freezes base hourly wages, yet seasonal forecourt turnover is 45%. Which intervention best builds retention?",
      correct: "2",
      explanation: "Correct: Linking variable bonuses to clear team KPIs alongside a transparent promotion ladder (Attendant to Shift Supervisor) improves retention without breaching base-wage caps.",
      choices: Object.freeze([
        "Reduce training hours for new hires so they can be replaced faster whenever someone resigns.",
        "Require all seasonal workers to sign a penalty clause if they leave before six months.",
        "Introduce team-based KPI incentives (V-Power upsells, mystery-shopper scores, zero HSSE incidents) paired with a clear Attendant-to-Shift-Supervisor progression pathway."
      ])
    }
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

      const record = {
        id: key[index].id,
        selected: item.selected,
        correct: key[index].correct,
        isCorrect
      };
      if (key[index].term) record.term = key[index].term;
      if (key[index].prompt) record.prompt = key[index].prompt;
      if (key[index].choices) record.choices = [...key[index].choices];
      if (key[index].explanation) record.explanation = key[index].explanation;
      return record;
    });

    breakdown[group] = normalised[group].filter(item => item.isCorrect).length;
  }

  return { answers: normalised, score, maximum: MAXIMUM, breakdown };
}
