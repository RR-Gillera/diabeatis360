'use strict'

// Everything about WHAT we ask Gemini and how we clean what comes back. Pure functions (no Firebase, no network),
// so they are unit-tested (test/prompts.test.js).
//
// Health-safety rules from the root CLAUDE.md are enforced here, not left to the model alone:
//   - the prompt carries the user's diabetes type and allergies and forbids diagnosis, medication changes and insulin doses;
//   - anything the model returns that mentions one of the user's allergens is removed before it reaches the app.
// Since DECISIONS.md D40 the prompt also carries advice for the person's diabetes type and the ingredients they do not
// eat, and those ingredients are removed the same way. Both checks know each food's other names (food-words.js), so
// "Pork" also catches "lechon" and "baboy".

const { wordsFor } = require('./food-words')
const { MEAL_PHOTOS, MEAL_PHOTO_KEYS, describeMealPhotos } = require('./meal-photos')

// DECISIONS.md D68 (against hallucination): the rules below also tell the model to use only the facts it is given and to
// leave out what it is not sure of. The prompt is not the only guard: meal numbers are calculated from Food_Database on
// the server (cleanMeals), any text that mentions medicine is removed (MEDICINE_WORDS), the model runs at a low
// temperature (gemini.js), and a doctor reviews every meal and exercise suggestion before the patient sees it (D67).
const SYSTEM_RULES = [
  'You are a nutrition and physical-activity assistant inside a diabetes self-management app for Filipino patients.',
  'You give general lifestyle guidance only. You NEVER diagnose, NEVER suggest starting, stopping or changing any medication,',
  'and NEVER give insulin or drug doses. If something sounds urgent, tell the person to contact their doctor.',
  'Do not mention medicines, insulin, supplements or herbal remedies at all.',
  'You MUST avoid every allergen the user lists, including as an ingredient.',
  'You MUST also leave out every ingredient the user says they do not eat.',
  'Prefer affordable, common Filipino foods and low glycemic index choices. Keep amounts realistic and portions moderate.',
  'Use only the facts given in this message and well-established, general health advice. Never invent numbers, statistics,',
  'studies, percentages or health claims. If you are not sure something is true, leave it out.',
  'Answer only with JSON that matches the requested schema. All numbers are plain numbers (no units).',
].join(' ')

const LANGUAGE_NAMES = { English: 'English', Filipino: 'Filipino (Tagalog)' }

// What each diabetes type changes in the advice (DECISIONS.md D40). General lifestyle guidance only: never medicine and
// never insulin amounts (SYSTEM_RULES). A type that is not stated gets no extra line.
const TYPE_GUIDANCE = {
  'Type 1': {
    meal: 'Type 1 diabetes: keep the carbohydrates in each meal moderate and steady from meal to meal, and make carbs_g accurate, because the person plans their insulin around it. Never mention insulin amounts.',
    exercise: 'Type 1 diabetes: activity can lower blood sugar during it and for hours after. Every caution must remind the person to check their blood sugar before starting and to keep a fast-acting sugar snack, such as candy or juice, within reach.',
    label: 'Type 1 diabetes: judge the product mainly by its carbohydrates and sugar per serving, and give the grams of carbohydrate in one serving in the insight.',
    risk: 'Type 1 diabetes: the risk is of poor blood sugar control and its complications, not of getting diabetes. Advice is about steady meals, regular checks, and planning activity safely. Never mention insulin amounts.',
  },
  'Type 2': {
    meal: 'Type 2 diabetes: favour high-fibre, low glycemic index meals with vegetables and lean protein, a controlled portion of rice (about one cup of cooked rice or less, brown rice when possible), and no sugary drinks.',
    exercise: 'Type 2 diabetes: favour regular moderate activity, such as a brisk walk after meals, which helps lower blood sugar. Every caution must say to stop and check their blood sugar if they feel shaky, dizzy or sweaty.',
    label: 'Type 2 diabetes: judge the product by its sugar, refined carbohydrates, fibre and sodium per serving.',
    risk: 'Type 2 diabetes: the risk is of poor blood sugar control and its complications. Advice is about portion control, fibre, regular activity, regular checks and keeping follow-up visits with the doctor.',
  },
  Prediabetes: {
    meal: 'Prediabetes: the goal is to prevent type 2 diabetes. Suggest simple swaps the person can keep up: smaller portions of white rice, no sugary drinks, more vegetables, fibre and lean protein, and portions that support a healthy weight.',
    exercise: 'Prediabetes: the goal is to prevent type 2 diabetes. Encourage building up to about 150 minutes of moderate activity a week, such as brisk walking.',
    label: 'Prediabetes: judge the product by its added sugar, refined carbohydrates and fibre, and say how it fits eating to prevent type 2 diabetes.',
    risk: 'Prediabetes: the risk is of progressing to type 2 diabetes. Advice is about preventing it: smaller portions of white rice, no sugary drinks, about 150 minutes of moderate activity a week, and a healthy weight.',
  },
}

// Older app versions saved 'Pre-Diabetic'; the app's code is 'Prediabetes' (DECISIONS.md D25).
const diabetesTypeOf = (value) => (/^pre-?diabet(ic|es)$/i.test(String(value ?? '').trim()) ? 'Prediabetes' : String(value ?? '').trim())

// The diet choices are Everything and Vegetarian (D40). Older answers still work: 'Diabetic Diet' is Everything (the
// advice is for a person with diabetes anyway) and 'No Pork' is Everything with pork among the ingredients not eaten.
function dietOf(value) {
  const diet = String(value ?? '').trim()
  if (!diet) return 'not stated'
  return diet === 'Vegetarian' ? 'Vegetarian' : 'Everything'
}

/** "Peanuts, Shellfish; dairy" -> ['peanuts', 'shellfish', 'dairy']. "None" or empty -> []. Also reads the ingredients someone does not eat. */
function parseAllergens(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[,;\n]/)
  return list
    .map((item) => String(item).trim().toLowerCase())
    .filter((item) => item && !['none', 'no', 'n/a', 'na', 'wala', 'nothing'].includes(item))
}

/** The ingredients someone does not eat (Users.disliked_ingredients, D40), with pork for an old 'No Pork' answer. */
function dislikedIngredients(profile) {
  const list = parseAllergens(profile.disliked_ingredients)
  if (String(profile.dietary_preference ?? '').trim() === 'No Pork' && !list.includes('pork')) list.push('pork')
  return list
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Which of `items` (allergens, or ingredients someone does not eat) appear in `text`, on whole words only. A listed
 * food also counts under its other names (food-words.js), so "Sinigang na Hipon" is caught for "Seafood"; a typed one
 * counts in singular or plural ("peanut brittle" for "peanuts"). "coconut" is never mistaken for "nut".
 */
function containsAllergen(text, items) {
  const haystack = String(text ?? '').toLowerCase()
  return items.filter((item) => wordsFor(item).some((word) => new RegExp(`(^|[^a-z])${escapeRegExp(word)}($|[^a-z])`).test(haystack)))
}

/** The person, as the prompt describes them. `kind` ('meal', 'exercise' or 'label') picks the advice for their type. */
function describeProfile(profile, kind) {
  const allergens = parseAllergens(profile.allergies)
  const disliked = dislikedIngredients(profile)
  const type = diabetesTypeOf(profile.diabetes_type)
  return [
    `Diabetes type: ${type || 'not stated'}`,
    `Allergies (must avoid): ${allergens.length ? allergens.join(', ') : 'none declared'}`,
    `Ingredients they do not eat (never use): ${disliked.length ? disliked.join(', ') : 'none'}`,
    `Dietary preference: ${dietOf(profile.dietary_preference)}`,
    `Activity level: ${profile.activity_level || 'not stated'}`,
    TYPE_GUIDANCE[type]?.[kind] ?? '',
  ].filter(Boolean).join('\n')
}

function describeReading(reading) {
  if (!reading) return 'Latest blood sugar reading: none recorded yet.'
  const when = reading.context === 'after_meal' ? 'after a meal' : 'before a meal'
  return `Latest blood sugar reading: ${reading.reading_mgdl} mg/dL ${when} (classified ${reading.interpretation}).`
}

// The foods a meal may be built from (D68), each with its id. The handler has already removed the foods the person must
// avoid, so the model never sees them. The nutrients are shown so the model can balance the meal; it never writes them.
function describeFoods(foods) {
  const amount = (value, unit) => (value === null || value === undefined ? '?' : `${value} ${unit}`)
  const lines = foods.map((food) => `- ${food.id}: ${food.food_name}; GI ${food.glycemic_index ?? '?'}; ${amount(food.calories, 'kcal')}; carbs ${amount(food.carbs_g, 'g')}; fiber ${amount(food.fiber_g, 'g')}`)
  return `The Filipino food list (id: food and serving; GI; nutrition per serving):\n${lines.join('\n')}`
}

// D68: a meal is built ONLY from the food list, by id, and the server adds up the nutrition. Seasonings have too few
// calories to count and are listed by name.
const MEAL_TASK = [
  'Suggest exactly 3 different meal options for the person\'s NEXT meal.',
  'Build every meal ONLY from foods in the list above: put each one in "foods" with its exact id and the number of servings (0.5, 1, 1.5 or 2).',
  'Never use a food that is not in the list. Do not write any calories or nutrients: the app calculates them from the list.',
  'In "seasonings" you may add up to 4 seasonings only (for example garlic, onion, ginger, tomato, calamansi, vinegar, salt, pepper or water). Nothing else.',
  'Give each meal a short Filipino-style name that matches its foods, a short tagline, and a one-sentence insight on why it suits this person, based only on the GI and nutrition shown.',
].join(' ')

// D68: exercises stay free-form (the team's choice), with stricter rules than before. The server also drops any
// exercise that mentions medicine, any benefit with a made-up figure, and anything above light intensity after a low reading.
const EXERCISE_TASK = [
  'Suggest exactly 3 gentle physical activities suitable right now.',
  'Only common, low-risk activities a person can do at home or nearby with no equipment, or only a chair, a wall or a resistance band (for example walking, marching in place, chair exercises, stretching, light dancing).',
  'For each give a short tagline, a one-sentence description, a realistic duration in minutes, exactly 3 short benefits, and a short caution.',
  'Benefits must be general, well-known effects of activity, with no numbers or percentages. Do not give heart rates or calories burned.',
  'Never suggest strenuous exercise. If the latest reading is low, suggest only light activities and say in the caution to treat the low reading first.',
].join(' ')

function buildRecommendationPrompt({ kind, profile, reading, foods }) {
  const language = LANGUAGE_NAMES[profile.language_preference] ?? 'English'
  const task = kind === 'meal'
    ? `${MEAL_TASK}\nFor each also set "photo" to the key of the sample photo closest to the meal (use rice_plate when none is close):\n${describeMealPhotos()}`
    : EXERCISE_TASK
  return {
    system: SYSTEM_RULES,
    user: [
      `Respond in ${language}.`,
      describeProfile(profile, kind),
      describeReading(reading),
      kind === 'meal' ? describeFoods(foods) : '',
      task,
    ].filter(Boolean).join('\n\n'),
  }
}

// How to read the numbers (D65). Philippine labels vary: the unit is often in the row name ("Sodium (mg) | 390"), a
// "% REI/RNI" or "% Daily Value" column sits next to the amounts, and some print only per 100 g or energy in kJ. A
// Pee Wee label read this way came back with calories, carbs and sodium missing, which the app used to show as 0.
const LABEL_READING_RULES = [
  'Reading the numbers: take each amount from the "Amount per serving" column. The unit is often written in the row name, for example "Sodium (mg)  390" means 390 mg. Ignore the "% Daily Value", "% RENI" or "% REI/RNI" column and footnotes such as "Calories per gram: Fat 9 Carb 4 Protein 4".',
  'calories = "Calories" or "Energy" in kcal (if only kJ is printed, divide by 4.184). carbs_g = "Total Carbohydrate(s)". fiber_g = "Dietary Fiber" or "Fibre". sugar_g = "Sugar(s)" or "Total Sugar". protein_g = "Protein". sodium_mg = "Sodium" in mg (if only salt in g is printed, multiply it by 400).',
  'If the label prints only per-100 g amounts, convert them to one serving using the serving size.',
  'Write 0 only when the label prints 0. If a nutrient is not printed or you cannot read it, set it to null. Never guess a number.',
]

function buildLabelPrompt({ profile }) {
  const language = LANGUAGE_NAMES[profile.language_preference] ?? 'English'
  return {
    system: SYSTEM_RULES,
    user: [
      `Respond in ${language}.`,
      describeProfile(profile, 'label'),
      'The attached photo should show a food product\'s nutrition facts label. Read it carefully.',
      'If the label is not readable or is not a nutrition label, set "readable" to false and leave the other fields empty.',
      // D69: better a retake than a wrong number.
      'Also set "readable" to false if you cannot clearly read both the Calories and the Total Carbohydrate amounts (for example because of glare on a shiny package, blur, or an edge cut off).',
      'Otherwise fill in the product name, brand and serving size, the nutrients PER SERVING, the ingredients text if visible,',
      'and judge how suitable the product is for THIS person (suitable, caution or unsuitable) with a short personalised insight.',
      ...LABEL_READING_RULES,
      'Add up to 4 "alternatives": common Filipino foods that are healthier swaps ("instead_of" -> "try").',
    ].join('\n\n'),
  }
}

// ---- AI Diabetes Risk Prediction (DECISIONS.md D51) ---------------------------------------------------------
// The level was already decided by the rule in risk.js. Gemini only explains it in plain words and gives advice in the
// three groups the manuscript names: prevention, correction and maintenance. The facts it gets are the rule's own
// numbers, so it has nothing else to reason from, and it is told not to invent causes.
const RISK_RULES = [
  'The risk level below was already decided by the app from the person\'s own readings. Explain it; never change it or say it is wrong.',
  'It is a guide, not a diagnosis: never say the person has a disease or a complication.',
  'Only use the facts given. Never name a cause that is not in them (for example a meal, stress or an illness).',
].join(' ')

const FACT_LINES = {
  in_range: (value) => `Readings in the normal range over the last 30 days: ${value.percent}%.`,
  dangerous: (value) => `Critical readings: ${value.critical}. Low readings: ${value.low}.`,
  average: (value) => `Average ${value.context === 'after_meal' ? 'after-meal' : 'before-meal'} reading: ${value.mgdl} mg/dL (the top of the normal range is ${value.limit}).`,
  trend: (value) => (value.percent === null
    ? 'Trend: not enough earlier readings to compare.'
    : `Last 7 days compared with the weeks before: ${value.percent > 0 ? '+' : ''}${value.percent}%.`),
  activity: (value) => `Activity level: ${value.level || 'not stated'}.`,
}

function buildRiskPrompt({ profile, assessment }) {
  const language = LANGUAGE_NAMES[profile.language_preference] ?? 'English'
  return {
    system: `${SYSTEM_RULES} ${RISK_RULES}`,
    user: [
      `Respond in ${language}.`,
      describeProfile(profile, 'risk'),
      `Risk level: ${assessment.level.toUpperCase()} (score ${assessment.score} of ${assessment.max_score}, from ${assessment.readings_used} readings).`,
      assessment.factors.map((factor) => FACT_LINES[factor.key]?.(factor.value)).filter(Boolean).join('\n'),
      'Write a "summary" of 2 or 3 short sentences that explains the level from these facts.',
      'Then give up to 3 short, practical tips in each group: "prevention" (to keep the risk from growing), "correction" (to improve what the facts show is off; leave it empty if nothing is off), and "maintenance" (habits to keep). Prefer common Filipino foods and activities.',
    ].join('\n\n'),
  }
}

// ---- response schemas (Gemini's OpenAPI subset) ------------------------------------------------------------
const NUMBER = { type: 'NUMBER' }
const STRING = { type: 'STRING' }

/**
 * The meal answer (D68). `foodIds` are the ids of the foods in the prompt: Gemini's "enum" makes it pick one of them,
 * and cleanMeals checks again, because the schema is a request, not a guarantee. There are no nutrient fields at all:
 * the server adds them up from Food_Database.
 */
function mealSchemaFor(foodIds) {
  return {
    type: 'OBJECT',
    properties: {
      items: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            name: STRING, tagline: STRING, insight: STRING,
            foods: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: { food_id: { type: 'STRING', enum: foodIds }, servings: NUMBER },
                required: ['food_id', 'servings'],
              },
            },
            seasonings: { type: 'ARRAY', items: STRING },
            photo: { type: 'STRING', enum: MEAL_PHOTO_KEYS },
          },
          required: ['name', 'tagline', 'insight', 'foods', 'seasonings', 'photo'],
        },
      },
    },
    required: ['items'],
  }
}

const exerciseSchema = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { name: STRING, tagline: STRING, description: STRING, duration_minutes: NUMBER, intensity: STRING, benefits: { type: 'ARRAY', items: STRING }, caution: STRING },
        required: ['name', 'tagline', 'description', 'duration_minutes', 'intensity', 'benefits', 'caution'],
      },
    },
  },
  required: ['items'],
}

// The nutrients a scan reads, in the order a label usually lists them (D65).
const LABEL_NUTRIENTS = ['calories', 'sodium_mg', 'carbs_g', 'fiber_g', 'sugar_g', 'protein_g']
// A nutrient must always be answered, but may be null: "not on the label / could not read it" is then different from 0.
const NUTRIENT = { type: 'NUMBER', nullable: true }

const labelSchema = {
  type: 'OBJECT',
  properties: {
    readable: { type: 'BOOLEAN' },
    product_name: STRING, brand: STRING, serving_size: STRING, ingredients_text: STRING,
    ...Object.fromEntries(LABEL_NUTRIENTS.map((key) => [key, NUTRIENT])),
    health_rating: { type: 'STRING', enum: ['suitable', 'caution', 'unsuitable'] },
    insight: STRING,
    alternatives: { type: 'ARRAY', items: { type: 'OBJECT', properties: { instead_of: STRING, try: STRING }, required: ['instead_of', 'try'] } },
  },
  // Without an order Gemini writes the fields alphabetically: alternatives and calories before it has read the product.
  // This order reads the label first (product, serving size, the nutrients top to bottom) and judges it last.
  propertyOrdering: ['readable', 'product_name', 'brand', 'serving_size', ...LABEL_NUTRIENTS, 'ingredients_text', 'health_rating', 'insight', 'alternatives'],
  required: ['readable', ...LABEL_NUTRIENTS],
}

const riskSchema = {
  type: 'OBJECT',
  properties: {
    summary: STRING,
    prevention: { type: 'ARRAY', items: STRING },
    correction: { type: 'ARRAY', items: STRING },
    maintenance: { type: 'ARRAY', items: STRING },
  },
  required: ['summary', 'prevention', 'correction', 'maintenance'],
}

// ---- cleaning what the model returns -----------------------------------------------------------------------
const text = (value, max = 240) => String(value ?? '').trim().slice(0, max)
const number = (value, max = 10000) => {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n * 10) / 10, max) : 0
}

/**
 * A nutrient read from a label (D65): a number, or null when the label does not show it or it could not be read. Unlike
 * number() it never turns "missing" into 0, because 0 g of carbohydrate is a real (and very different) answer. A
 * number written as text ("142", "390 mg", "1,200") is still accepted.
 */
const nutrient = (value, max) => {
  if (value === null || value === undefined) return null
  const n = typeof value === 'string' ? Number(value.replace(/,/g, '').match(/\d+(\.\d+)?/)?.[0] ?? NaN) : Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n * 10) / 10, max) : null
}

/**
 * The sample photo for a meal (D60): the key Gemini picked if it is one of ours, or null when it is not, or when the
 * photo shows something the person avoids (meal-photos.js `shows`).
 */
function mealPhotoFor(key, avoid) {
  if (typeof key !== 'string' || !Object.hasOwn(MEAL_PHOTOS, key)) return null
  return containsAllergen(MEAL_PHOTOS[key].shows.join(' '), avoid).length ? null : key
}

// Words that mean the model strayed into medicine. Text that has one is dropped, whatever the model was told (root
// CLAUDE.md: the AI never changes medication or gives insulin doses). English and Filipino. Used for the risk advice
// (D51) and, since D68, for the meal and exercise suggestions too.
const MEDICINE_WORDS = /\b(insulin|metformin|medication|medications|medicine|medicines|dose|doses|dosage|tablet|tablets|pill|pills|supplement|supplements|gamot|tableta)\b/i
const mentionsMedicine = (value) => MEDICINE_WORDS.test(String(value ?? ''))
/** The text, or '' when it mentions medicine. */
const noMedicine = (value) => (mentionsMedicine(value) ? '' : value)

// The servings a meal may use (D68). Anything else is moved to the nearest one, so 7 cups of rice cannot happen.
const SERVINGS = [0.5, 1, 1.5, 2]
const nearestServing = (value) => {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 1
  return SERVINGS.reduce((best, step) => (Math.abs(step - n) < Math.abs(best - n) ? step : best), 1)
}

// "Steamed white rice (1 cup, 158 g)" -> "Steamed white rice". The serving is shown separately.
const shortFoodName = (name) => String(name ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim()

const MEAL_NUTRIENTS = ['calories', 'carbs_g', 'protein_g', 'fiber_g', 'sugar_g']

/**
 * A meal's nutrition, added up from the database rows (D68): each food's value per serving times its servings.
 * A nutrient is null ("—" in the app, like D65) when any food in the meal has no value for it, so a total is never
 * quietly too low. Rounded to whole kcal and 0.1 g.
 */
function mealNutrition(parts) {
  return Object.fromEntries(MEAL_NUTRIENTS.map((key) => {
    const values = parts.map(({ food, servings }) => (typeof food[key] === 'number' && Number.isFinite(food[key]) ? food[key] * servings : null))
    if (!values.length || values.some((value) => value === null)) return [key, null]
    const total = values.reduce((sum, value) => sum + value, 0)
    return [key, key === 'calories' ? Math.round(total) : Math.round(total * 10) / 10]
  }))
}

/**
 * Meals (D68). Each meal must be built from `foods` (the Food_Database rows given in the prompt, with their ids): an
 * unknown id is dropped, servings are moved to 0.5, 1, 1.5 or 2, and the same food twice is merged. A meal with no
 * known food left is dropped. Every number comes from the rows, never from the model. A meal is also dropped when its
 * name, foods or seasonings mention something to avoid (an allergen or an ingredient not eaten) or its name mentions
 * medicine; a tagline or insight that mentions medicine is blanked.
 */
function cleanMeals(items, avoid, foods = []) {
  const byId = new Map(foods.map((food) => [food.id, food]))
  return (Array.isArray(items) ? items : [])
    .map((item) => {
      const servingsById = new Map()
      for (const entry of Array.isArray(item?.foods) ? item.foods : []) {
        const id = String(entry?.food_id ?? '')
        if (!byId.has(id)) continue
        servingsById.set(id, Math.min(2, (servingsById.get(id) ?? 0) + nearestServing(entry?.servings)))
      }
      const parts = [...servingsById].map(([id, servings]) => ({ food: byId.get(id), servings })).slice(0, 6)
      const seasonings = (Array.isArray(item?.seasonings) ? item.seasonings : []).map((entry) => text(entry, 30)).filter(Boolean).slice(0, 4)
      return {
        name: text(item?.name, 80),
        tagline: noMedicine(text(item?.tagline, 120)),
        insight: noMedicine(text(item?.insight, 300)),
        ...mealNutrition(parts),
        // What the meal is made of, for the app and the doctor (D67): the database food, its serving and how many.
        foods: parts.map(({ food, servings }) => ({ food_id: food.id, name: shortFoodName(food.food_name), serving: text(food.food_name, 120), servings })),
        // The list the Meal Details screen has always shown: the foods with their servings, then the seasonings.
        ingredients: [...parts.map(({ food, servings }) => `${servings} x ${text(food.food_name, 80)}`), ...seasonings],
        seasonings,
        photo: mealPhotoFor(item?.photo, avoid),
      }
    })
    .filter((meal) => meal.name && meal.foods.length && !mentionsMedicine(meal.name)
      && !containsAllergen(`${meal.name} ${meal.foods.map((food) => food.serving).join(' ')} ${meal.seasonings.join(' ')}`, avoid).length)
    .slice(0, 3)
}

// A benefit with a figure in it ("lowers blood sugar by 20%") is the kind of claim a model makes up (D68).
const HAS_FIGURE = /\d/

/**
 * Exercises: free-form (the team's choice in D68), but cleaned. An exercise is dropped when its name, description or
 * caution mentions medicine, or when it is above light intensity after a low reading (`lowReading`). A benefit that
 * mentions medicine or has a figure in it is dropped; at most 3 are kept.
 */
function cleanExercises(items, { lowReading = false } = {}) {
  return (Array.isArray(items) ? items : [])
    .map((item) => ({
      name: text(item?.name, 80),
      tagline: noMedicine(text(item?.tagline, 80)),
      description: text(item?.description, 240),
      benefits: (Array.isArray(item?.benefits) ? item.benefits : [])
        .map((entry) => text(entry, 100)).filter((entry) => entry && !mentionsMedicine(entry) && !HAS_FIGURE.test(entry)).slice(0, 3),
      duration_minutes: Math.max(5, Math.min(120, Math.round(number(item?.duration_minutes, 120)))),
      intensity: ['light', 'moderate'].includes(String(item?.intensity).toLowerCase()) ? String(item.intensity).toLowerCase() : 'light',
      caution: text(item?.caution, 200),
    }))
    .filter((exercise) => exercise.name
      && !mentionsMedicine(`${exercise.name} ${exercise.description} ${exercise.caution}`)
      && !(lowReading && exercise.intensity !== 'light'))
    .slice(0, 3)
}

/**
 * Scan result: numbers clamped, and an allergen in the ingredients forces a warning and an "unsuitable" rating. A
 * healthier alternative is dropped when it has an allergen or an ingredient the person does not eat (`disliked`).
 */
function cleanLabel(raw, allergens, disliked = []) {
  if (!raw || raw.readable === false) return { readable: false }
  const ingredientsText = text(raw.ingredients_text, 1200)
  const matched = containsAllergen(`${raw.product_name ?? ''} ${ingredientsText}`, allergens)
  let rating = ['suitable', 'caution', 'unsuitable'].includes(raw.health_rating) ? raw.health_rating : 'caution'
  if (matched.length) rating = 'unsuitable'
  return {
    readable: true,
    product_name: text(raw.product_name, 100) || 'Unknown product',
    ingredients_text: ingredientsText,
    brand: text(raw.brand, 80),
    serving_size: text(raw.serving_size, 60),
    calories: nutrient(raw.calories, 3000),
    carbs_g: nutrient(raw.carbs_g, 500),
    sugar_g: nutrient(raw.sugar_g, 300),
    fiber_g: nutrient(raw.fiber_g, 100),
    protein_g: nutrient(raw.protein_g, 300),
    sodium_mg: nutrient(raw.sodium_mg, 10000),
    health_rating: rating,
    insight: text(raw.insight, 400),
    allergen_warnings: matched.map((allergen) => `Contains ${allergen}`),
    alternatives: (Array.isArray(raw.alternatives) ? raw.alternatives : [])
      .map((entry) => ({ instead_of: text(entry?.instead_of, 60), try: text(entry?.try, 80) }))
      .filter((entry) => entry.instead_of && entry.try && !containsAllergen(entry.try, [...allergens, ...disliked]).length)
      .slice(0, 4),
  }
}

// ---- Can these label numbers be right? (DECISIONS.md D69) ---------------------------------------------------
// Gemini sometimes misreads a label it can only partly see: glare on a foil bag, blur, an edge cut off. In team testing
// on 2026-12-07 a Piattos label came back as 0 kcal several times before a later try read it. A reading that fails one
// of these checks is handled like a blurry photo: not shown, not saved, not counted, and the person is asked to retake
// it. The checks catch numbers that CANNOT be right; they never prove that a number is right.
const ROUNDING_G = 1 // labels round grams to the nearest gram ("less than 1 g")
const ROUNDING_KCAL = 10 // and calories to the nearest 5 or 10 kcal
// Carbohydrate and protein give about 4 kcal per gram. The check asks for only half of that, so a sugar-free product
// whose carbohydrate is mostly sugar alcohol (about 2 kcal per gram) is not refused by mistake.
const MIN_KCAL_PER_GRAM = 2

/**
 * Checks a cleaned, readable scan (cleanLabel). Returns null when the numbers can be right, otherwise why not:
 *   'missing'      the calories or the total carbohydrate were not read: the two numbers a person with diabetes needs;
 *   'inconsistent' the numbers contradict each other, so part of the label was misread.
 */
function checkLabelReading(result) {
  const { calories, carbs_g: carbs, sugar_g: sugar, fiber_g: fiber, protein_g: protein } = result
  if (calories === null || carbs === null) return 'missing'
  // Every nutrient 0 is how an unread label looks (and only plain water really says it).
  if (LABEL_NUTRIENTS.every((key) => result[key] === 0)) return 'inconsistent'
  // Sugar and fiber are part of the total carbohydrate, so neither can be more than it.
  if ((sugar ?? 0) > carbs + ROUNDING_G || (fiber ?? 0) > carbs + ROUNDING_G) return 'inconsistent'
  // The carbohydrate (without fiber) and protein alone give at least this many calories: "0 kcal with 23 g of
  // carbohydrate" cannot be right.
  const minimumCalories = MIN_KCAL_PER_GRAM * (Math.max(0, carbs - (fiber ?? 0)) + (protein ?? 0))
  if (calories + ROUNDING_KCAL < minimumCalories) return 'inconsistent'
  return null
}

/** Risk advice: lengths capped, and a tip dropped if it names an allergen, an ingredient not eaten, or medicine. */
function cleanRiskAdvice(raw, avoid) {
  const safe = (value) => Boolean(value) && !mentionsMedicine(value) && !containsAllergen(value, avoid).length
  const list = (value) => (Array.isArray(value) ? value : []).map((entry) => text(entry, 200)).filter(safe).slice(0, 3)
  const summary = text(raw?.summary, 600)
  return {
    summary: safe(summary) ? summary : '',
    prevention: list(raw?.prevention),
    correction: list(raw?.correction),
    maintenance: list(raw?.maintenance),
  }
}

module.exports = {
  buildRiskPrompt, riskSchema, cleanRiskAdvice,
  parseAllergens, dislikedIngredients, diabetesTypeOf, containsAllergen, buildRecommendationPrompt, buildLabelPrompt, TYPE_GUIDANCE,
  mealSchemaFor, exerciseSchema, labelSchema, LABEL_NUTRIENTS, cleanMeals, mealPhotoFor, cleanExercises, cleanLabel, SYSTEM_RULES,
  mealNutrition, mentionsMedicine, nearestServing, checkLabelReading,
}
