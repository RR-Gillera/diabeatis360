'use strict'
// Pure-logic tests for the AI prompts and the cleaning of model output. Run: npm test (inside functions/)
const assert = require('node:assert/strict')
const { test } = require('node:test')

const {
  buildLabelPrompt, buildRecommendationPrompt, checkLabelReading, cleanExercises, cleanLabel, cleanMeals, containsAllergen, dislikedIngredients, mealPhotoFor, mealSchemaFor, parseAllergens,
  LABEL_NUTRIENTS, labelSchema, mealNutrition, mentionsMedicine, nearestServing, SYSTEM_RULES, TYPE_GUIDANCE,
} = require('../lib/prompts')
const { MEAL_PHOTO_KEYS } = require('../lib/meal-photos')

// A small Food_Database (D68): meals may only be built from these, and every number comes from them.
const FOODS = [
  { id: 'rice', food_name: 'Brown rice (1 cup, 195 g)', glycemic_index: 58, calories: 218, carbs_g: 45.8, protein_g: 4.5, fiber_g: 3.5, sugar_g: null },
  { id: 'chicken', food_name: 'Grilled chicken breast, skinless (100 g)', glycemic_index: 0, calories: 165, carbs_g: 0, protein_g: 31, fiber_g: 0, sugar_g: 0 },
  { id: 'papaya', food_name: 'Papaya (1 cup cubes, 145 g)', glycemic_index: 56, calories: 62, carbs_g: 15.7, protein_g: 0.7, fiber_g: 2.5, sugar_g: 11.3 },
  { id: 'ampalaya', food_name: 'Ampalaya / bitter gourd, cooked (1 cup, 124 g)', glycemic_index: 15, calories: 24, carbs_g: 5.4, protein_g: 1, fiber_g: 2.5, sugar_g: 2.4 },
  { id: 'bangus', food_name: 'Bangus / milkfish, grilled (100 g)', glycemic_index: 0, calories: 190, carbs_g: 0, protein_g: 26.3, fiber_g: 0, sugar_g: 0 },
]
const meal = (name, foods, extra = {}) => ({ name, tagline: 't', insight: 'ok', foods, seasonings: [], photo: 'rice_plate', ...extra })

test('parseAllergens splits, lowercases and ignores "none"', () => {
  assert.deepEqual(parseAllergens('Peanuts, Shellfish; dairy'), ['peanuts', 'shellfish', 'dairy'])
  assert.deepEqual(parseAllergens('None'), [])
  assert.deepEqual(parseAllergens(''), [])
  assert.deepEqual(parseAllergens(undefined), [])
  assert.deepEqual(parseAllergens(['Egg', ' Soy ']), ['egg', 'soy'])
})

test('containsAllergen finds allergens case-insensitively', () => {
  assert.deepEqual(containsAllergen('Chicken Adobo with PEANUT sauce', ['peanut', 'egg']), ['peanut'])
  assert.deepEqual(containsAllergen('Grilled fish', ['peanut']), [])
})

test('the meal prompt carries diabetes type, allergies and the safety rules', () => {
  const { system, user } = buildRecommendationPrompt({
    kind: 'meal',
    profile: { diabetes_type: 'Type 2', allergies: 'Peanuts, Shellfish', dietary_preference: 'No Pork', activity_level: 'Light', language_preference: 'Filipino' },
    reading: { reading_mgdl: 190, context: 'after_meal', interpretation: 'high' },
    foods: [{ id: 'ph-brown-rice', food_name: 'Brown Rice (1 cup)', glycemic_index: 68, category: 'Grains', calories: 110, carbs_g: 45.8, fiber_g: null }],
  })
  assert.match(user, /Type 2/)
  assert.match(user, /peanuts, shellfish/)
  // An old 'No Pork' answer (D40): the diet is Everything and pork is among the ingredients not eaten.
  assert.match(user, /Dietary preference: Everything/)
  assert.match(user, /do not eat \(never use\): pork/)
  assert.ok(user.includes(TYPE_GUIDANCE['Type 2'].meal), 'the Type 2 advice for meals')
  assert.match(user, /190 mg\/dL after a meal/)
  assert.match(user, /Filipino \(Tagalog\)/)
  // D68: each food with its id and nutrients; the model builds meals from these ids and writes no numbers itself.
  assert.match(user, /- ph-brown-rice: Brown Rice \(1 cup\); GI 68; 110 kcal; carbs 45.8 g; fiber \?/)
  assert.match(user, /ONLY from foods in the list/)
  assert.match(user, /Do not write any calories or nutrients/)
  assert.match(system, /Never invent numbers, statistics/)
  assert.match(system, /Do not mention medicines, insulin, supplements/)
  assert.match(system, /NEVER diagnose/)
  assert.match(system, /insulin or drug doses/)
  assert.match(system, /MUST avoid every allergen/)
  assert.match(system, /leave out every ingredient the user says they do not eat/)
  assert.equal(system, SYSTEM_RULES)
})

test('the exercise prompt forbids strenuous exercise when low', () => {
  const { user } = buildRecommendationPrompt({ kind: 'exercise', profile: {}, reading: null, foods: [] })
  assert.match(user, /Never suggest strenuous exercise/)
  assert.match(user, /If the latest reading is low, suggest only light activities/)
  assert.match(user, /no numbers or percentages/)
  assert.match(user, /none recorded yet/)
})

test('cleanMeals drops any meal that mentions a declared allergen (in its name, foods or seasonings)', () => {
  const meals = cleanMeals([
    meal('Chicken Tinola', [{ food_id: 'chicken', servings: 1 }, { food_id: 'papaya', servings: 1 }], { seasonings: ['ginger'] }),
    meal('Kare-kare', [{ food_id: 'chicken', servings: 1 }], { seasonings: ['peanut sauce'] }),
    meal('Sinigang na Hipon', [{ food_id: 'ampalaya', servings: 1 }]),
  ], ['peanut', 'shrimp'], FOODS)
  assert.deepEqual(meals.map((entry) => entry.name), ['Chicken Tinola'])
})

test('D68: every number of a meal is added up from the food list; the model writes none', () => {
  const [result] = cleanMeals([meal('Chicken with papaya', [{ food_id: 'chicken', servings: 1 }, { food_id: 'papaya', servings: 2 }],
    // Numbers the model was told not to write are ignored.
    { calories: 9999, carbs_g: 1, protein_g: 1 })], [], FOODS)
  assert.equal(result.calories, 165 + 2 * 62)
  assert.equal(result.carbs_g, 31.4)
  assert.equal(result.protein_g, 32.4)
  assert.equal(result.fiber_g, 5)
  assert.equal(result.sugar_g, 22.6)
  assert.deepEqual(result.foods, [
    { food_id: 'chicken', name: 'Grilled chicken breast, skinless', serving: 'Grilled chicken breast, skinless (100 g)', servings: 1 },
    { food_id: 'papaya', name: 'Papaya', serving: 'Papaya (1 cup cubes, 145 g)', servings: 2 },
  ])
  assert.deepEqual(result.ingredients, ['1 x Grilled chicken breast, skinless (100 g)', '2 x Papaya (1 cup cubes, 145 g)'])
})

test('D68: a nutrient one food has no value for is null for the whole meal ("—"), never a quietly low total', () => {
  const [result] = cleanMeals([meal('Rice and chicken', [{ food_id: 'rice', servings: 1 }, { food_id: 'chicken', servings: 1 }])], [], FOODS)
  assert.equal(result.sugar_g, null, 'USDA has no sugar value for brown rice')
  assert.equal(result.carbs_g, 45.8)
  assert.deepEqual(mealNutrition([]), { calories: null, carbs_g: null, protein_g: null, fiber_g: null, sugar_g: null })
})

test('D68: a food that is not in the list is dropped, and a meal with none left is dropped', () => {
  const meals = cleanMeals([
    meal('Made-up dish', [{ food_id: 'lechon', servings: 1 }, { food_id: 'unicorn', servings: 1 }]),
    meal('Half real', [{ food_id: 'bangus', servings: 1 }, { food_id: 'pizza', servings: 3 }]),
    null,
    { tagline: 'no name', foods: [{ food_id: 'rice', servings: 1 }] },
  ], [], FOODS)
  assert.deepEqual(meals.map((entry) => entry.name), ['Half real'])
  assert.deepEqual(meals[0].foods.map((food) => food.food_id), ['bangus'])
  assert.equal(meals[0].calories, 190)
})

test('D68: servings are moved to 0.5, 1, 1.5 or 2, and the same food twice is merged (at most 2)', () => {
  assert.equal(nearestServing(7), 2)
  assert.equal(nearestServing(0.2), 0.5)
  assert.equal(nearestServing(1.4), 1.5)
  assert.equal(nearestServing('abc'), 1)
  assert.equal(nearestServing(-3), 1)
  const [result] = cleanMeals([meal('Double rice', [{ food_id: 'rice', servings: 1 }, { food_id: 'rice', servings: 1.5 }])], [], FOODS)
  assert.deepEqual(result.foods.map((food) => [food.food_id, food.servings]), [['rice', 2]])
})

test('D68: medicine in a meal is removed: the meal by its name, the tagline or insight blanked', () => {
  const meals = cleanMeals([
    meal('Insulin-friendly bowl', [{ food_id: 'rice', servings: 1 }]),
    meal('Fish and greens', [{ food_id: 'bangus', servings: 1 }, { food_id: 'ampalaya', servings: 1 }], { tagline: 'Take with your metformin', insight: 'Low GI greens.' }),
  ], [], FOODS)
  assert.deepEqual(meals.map((entry) => entry.name), ['Fish and greens'])
  assert.equal(meals[0].tagline, '')
  assert.equal(meals[0].insight, 'Low GI greens.')
  assert.ok(mentionsMedicine('uminom ng gamot'))
  assert.ok(!mentionsMedicine('Brown rice with fish'))
})

test('D68: the meal schema only accepts the given food ids and has no nutrient fields', () => {
  const schema = mealSchemaFor(['rice', 'chicken'])
  const item = schema.properties.items.items
  assert.deepEqual(item.properties.foods.items.properties.food_id.enum, ['rice', 'chicken'])
  for (const key of ['calories', 'carbs_g', 'protein_g', 'fiber_g', 'sugar_g', 'ingredients']) assert.ok(!(key in item.properties), key)
})

test('cleanExercises keeps light or moderate and bounds the duration', () => {
  const list = cleanExercises([
    { name: 'Walk', description: 'x', duration_minutes: 500, intensity: 'HIGH', caution: 'c' },
    { name: 'Yoga', description: 'x', duration_minutes: 1, intensity: 'Moderate', caution: 'c' },
    { description: 'no name' },
  ])
  assert.equal(list.length, 2)
  assert.equal(list[0].duration_minutes, 120)
  assert.equal(list[0].intensity, 'light')
  assert.equal(list[1].duration_minutes, 5)
  assert.equal(list[1].intensity, 'moderate')
})

test('cleanExercises keeps a tagline and at most 3 benefits', () => {
  const [item] = cleanExercises([{ name: 'Walk', tagline: 'Low-impact', description: 'x', duration_minutes: 20, intensity: 'light', benefits: ['a', 'b', 'c', 'd'], caution: 'c' }])
  assert.equal(item.tagline, 'Low-impact')
  assert.deepEqual(item.benefits, ['a', 'b', 'c'])
})

test('D68: an exercise that mentions medicine is dropped; a benefit with a made-up figure is dropped', () => {
  const list = cleanExercises([
    { name: 'Walk', description: 'A brisk walk.', duration_minutes: 20, intensity: 'light', caution: 'Check your insulin dose first.', benefits: ['a'] },
    { name: 'Chair march', description: 'March while seated.', duration_minutes: 10, intensity: 'light', caution: 'Stop if dizzy.',
      benefits: ['Lowers blood sugar by 25%', 'Helps your muscles use sugar', 'Burns 150 calories', 'Better mood', 'Reduces need for medicine'] },
  ])
  assert.deepEqual(list.map((entry) => entry.name), ['Chair march'])
  assert.deepEqual(list[0].benefits, ['Helps your muscles use sugar', 'Better mood'])
})

test('D68: after a low reading only light exercise is kept', () => {
  const items = [
    { name: 'Brisk walk', description: 'x', duration_minutes: 20, intensity: 'moderate', caution: 'c' },
    { name: 'Stretching', description: 'x', duration_minutes: 10, intensity: 'light', caution: 'c' },
  ]
  assert.deepEqual(cleanExercises(items, { lowReading: true }).map((entry) => entry.name), ['Stretching'])
  assert.equal(cleanExercises(items).length, 2)
})

test('cleanLabel: unreadable input stays unreadable', () => {
  assert.deepEqual(cleanLabel({ readable: false }, []), { readable: false })
  assert.deepEqual(cleanLabel(null, []), { readable: false })
})

test('cleanLabel: an allergen in the ingredients forces "unsuitable" and a warning', () => {
  const result = cleanLabel({
    readable: true, product_name: 'Choco Bar', ingredients_text: 'sugar, cocoa, PEANUTS, milk', calories: 250, carbs_g: 30, sugar_g: 20,
    fiber_g: 2, protein_g: 5, sodium_mg: 100, health_rating: 'suitable', insight: 'looks fine',
    alternatives: [{ instead_of: 'Choco Bar', try: 'Peanut brittle' }, { instead_of: 'Choco Bar', try: 'Fresh mango' }],
  }, ['peanuts'])
  assert.equal(result.health_rating, 'unsuitable')
  assert.deepEqual(result.allergen_warnings, ['Contains peanuts'])
  // an alternative that itself contains the allergen is removed
  assert.deepEqual(result.alternatives.map((entry) => entry.try), ['Fresh mango'])
})

test('cleanLabel: an invalid rating falls back to caution', () => {
  const result = cleanLabel({ readable: true, product_name: 'X', health_rating: 'great' }, [])
  assert.equal(result.health_rating, 'caution')
  assert.equal(result.product_name, 'X')
})

// ---- D65: a nutrient that was not read is null, never a made-up 0
test('cleanLabel: a nutrient that is missing or unreadable stays null; a printed 0 stays 0', () => {
  // The Pee Wee label (2026-12-05): calories, carbs and sodium came back missing and were shown as 0.
  const result = cleanLabel({
    readable: true, product_name: 'Pee Wee Sizzling BBQ', calories: null, carbs_g: undefined, fiber_g: 0, sugar_g: 4, protein_g: 2,
    sodium_mg: 'not shown', health_rating: 'caution', insight: 'x',
  }, [])
  assert.equal(result.calories, null)
  assert.equal(result.carbs_g, null)
  assert.equal(result.sodium_mg, null)
  assert.equal(result.fiber_g, 0, 'the label prints 0 g fiber: a real 0')
  assert.equal(result.sugar_g, 4)
  assert.equal(result.protein_g, 2)
})

test('cleanLabel: a nutrient written as text is still read; a negative one is dropped', () => {
  const result = cleanLabel({ readable: true, product_name: 'X', calories: '142', sodium_mg: '390 mg', carbs_g: '1,200', fiber_g: -1 }, [])
  assert.equal(result.calories, 142)
  assert.equal(result.sodium_mg, 390)
  assert.equal(result.carbs_g, 500, 'still clamped to the maximum')
  assert.equal(result.fiber_g, null)
})

test('the label schema makes Gemini answer every nutrient (null allowed) and read the label before judging it', () => {
  for (const key of LABEL_NUTRIENTS) {
    assert.ok(labelSchema.required.includes(key), `${key} required`)
    assert.equal(labelSchema.properties[key].nullable, true, `${key} nullable`)
  }
  const order = labelSchema.propertyOrdering
  assert.deepEqual([...order].sort(), Object.keys(labelSchema.properties).sort(), 'every property is ordered')
  assert.ok(order.indexOf('calories') > order.indexOf('product_name'))
  assert.ok(order.indexOf('health_rating') > order.indexOf('protein_g'))
  const { user } = buildLabelPrompt({ profile: {} })
  assert.match(user, /Sodium \(mg\)/)
  assert.match(user, /set it to null/)
  assert.match(user, /kJ/)
})

test('the label prompt asks for a personalised judgement and Filipino swaps', () => {
  const { user } = buildLabelPrompt({ profile: { diabetes_type: 'Type 1', allergies: 'Milk' } })
  assert.match(user, /Type 1/)
  assert.match(user, /milk/)
  assert.match(user, /alternatives/)
  assert.match(user, /"readable" to false/)
})

test('containsAllergen matches singular and plural on whole words only', () => {
  assert.deepEqual(containsAllergen('peanut brittle', ['peanuts']), ['peanuts'])
  assert.deepEqual(containsAllergen('Peanuts and rice', ['peanut']), ['peanut'])
  assert.deepEqual(containsAllergen('egg drop soup', ['eggs']), ['eggs'])
  assert.deepEqual(containsAllergen('buko pie with coconut milk', ['nuts']), [])
  assert.deepEqual(containsAllergen('mixed nuts', ['nuts']), ['nuts'])
  assert.deepEqual(containsAllergen('Shellfish soup', ['shellfish']), ['shellfish'])
  assert.deepEqual(containsAllergen('tree nuts, sugar', ['tree nuts']), ['tree nuts'])
})

// ---- D40: the diabetes type, the ingredients someone does not eat, and the other names of each food

test('each diabetes type gets its own advice for meals, exercise and labels; no type, no extra advice', () => {
  for (const type of ['Type 1', 'Type 2', 'Prediabetes']) {
    for (const kind of ['meal', 'exercise']) {
      const { user } = buildRecommendationPrompt({ kind, profile: { diabetes_type: type }, reading: null, foods: [] })
      assert.ok(user.includes(TYPE_GUIDANCE[type][kind]), `${type} ${kind}`)
    }
    assert.ok(buildLabelPrompt({ profile: { diabetes_type: type } }).user.includes(TYPE_GUIDANCE[type].label), `${type} label`)
  }
  const { user } = buildRecommendationPrompt({ kind: 'meal', profile: {}, reading: null, foods: [] })
  for (const advice of Object.values(TYPE_GUIDANCE)) assert.ok(!user.includes(advice.meal))
  assert.match(user, /Diabetes type: not stated/)
  // The old label still finds its advice.
  assert.ok(buildRecommendationPrompt({ kind: 'exercise', profile: { diabetes_type: 'Pre-Diabetic' }, reading: null, foods: [] }).user.includes(TYPE_GUIDANCE.Prediabetes.exercise))
})

test('no type advice mentions an insulin amount or a medicine change', () => {
  for (const advice of Object.values(TYPE_GUIDANCE)) {
    for (const text of Object.values(advice)) assert.doesNotMatch(text, /\bunits?\b|\bdose|\bdosage|stop (taking|your)|change your (medicine|medication)/i)
  }
})

test('the ingredients someone does not eat are in the prompt, and an old No Pork answer adds pork once', () => {
  assert.deepEqual(dislikedIngredients({ disliked_ingredients: 'Ampalaya, Liver' }), ['ampalaya', 'liver'])
  assert.deepEqual(dislikedIngredients({ disliked_ingredients: '', dietary_preference: 'No Pork' }), ['pork'])
  assert.deepEqual(dislikedIngredients({ disliked_ingredients: 'Pork', dietary_preference: 'No Pork' }), ['pork'])
  assert.deepEqual(dislikedIngredients({}), [])
  const { user } = buildRecommendationPrompt({ kind: 'meal', profile: { disliked_ingredients: 'Ampalaya', dietary_preference: 'Vegetarian' }, reading: null, foods: [] })
  assert.match(user, /do not eat \(never use\): ampalaya/)
  assert.match(user, /Dietary preference: Vegetarian/)
  assert.match(buildRecommendationPrompt({ kind: 'meal', profile: { dietary_preference: 'Diabetic Diet' }, reading: null, foods: [] }).user, /Dietary preference: Everything/)
})

test('a listed food is also caught under its other names, in English or Filipino', () => {
  assert.deepEqual(containsAllergen('Sinigang na Hipon', ['seafood']), ['seafood'])
  assert.deepEqual(containsAllergen('Lechon kawali with rice', ['pork']), ['pork'])
  assert.deepEqual(containsAllergen('Ginisang baboy', ['Pork']), ['Pork'])
  assert.deepEqual(containsAllergen('Kare-kare', ['peanuts']), ['peanuts'])
  assert.deepEqual(containsAllergen('Pancit with shrimp', ['Hipon']), ['Hipon'], 'stored by its Filipino name')
  assert.deepEqual(containsAllergen('Adobong pusit', ['shellfish']), [], 'squid is not shellfish')
  assert.deepEqual(containsAllergen('Adobong pusit', ['seafood']), ['seafood'])
})

test('other names do not cause false alarms', () => {
  assert.deepEqual(containsAllergen('Ginataang kalabasa', ['dairy']), [], 'coconut milk is not dairy')
  assert.deepEqual(containsAllergen('Champorado with gatas', ['coconut milk']), [], '"gatas" (milk) is not "gata"')
  assert.deepEqual(containsAllergen('Tortang talong', ['eggs']), [], 'no egg word in the name')
  assert.deepEqual(containsAllergen('Eggplant salad', ['eggs']), [], '"eggplant" is not "egg"')
  assert.deepEqual(containsAllergen('Grilled tilapia', ['pork', 'beef']), [])
})

test('cleanMeals drops a meal with an ingredient the person does not eat, under any of its names', () => {
  const meals = cleanMeals([
    meal('Ginisang Ampalaya', [{ food_id: 'ampalaya', servings: 1 }], { seasonings: ['tomato'] }),
    meal('Lechon Kawali', [{ food_id: 'chicken', servings: 1 }], { seasonings: ['salt'] }),
    meal('Chicken Tinola', [{ food_id: 'chicken', servings: 1 }, { food_id: 'papaya', servings: 1 }], { seasonings: ['ginger'] }),
  ], ['bitter gourd', 'pork'], FOODS)
  assert.deepEqual(meals.map((entry) => entry.name), ['Chicken Tinola'])
})

test('cleanLabel: a healthier alternative with an ingredient the person does not eat is dropped', () => {
  const result = cleanLabel({
    readable: true, product_name: 'Soda', ingredients_text: 'water, sugar', calories: 150, carbs_g: 39, sugar_g: 39, health_rating: 'unsuitable', insight: 'x',
    alternatives: [{ instead_of: 'Soda', try: 'Ampalaya juice' }, { instead_of: 'Soda', try: 'Water with calamansi' }],
  }, [], ['bitter gourd'])
  assert.deepEqual(result.allergen_warnings, [], 'an ingredient someone does not eat is not an allergy warning')
  assert.deepEqual(result.alternatives.map((entry) => entry.try), ['Water with calamansi'])
})

// ---- sample meal photos (DECISIONS.md D60)
test('the meal prompt lists every sample photo, and the schema only accepts those keys', () => {
  const { user } = buildRecommendationPrompt({ kind: 'meal', profile: {}, reading: null, foods: [] })
  for (const key of MEAL_PHOTO_KEYS) assert.match(user, new RegExp(`- ${key}: `))
  const mealSchema = mealSchemaFor(['rice'])
  assert.deepEqual(mealSchema.properties.items.items.properties.photo.enum, MEAL_PHOTO_KEYS)
  assert.ok(mealSchema.properties.items.items.required.includes('photo'))
  const exercise = buildRecommendationPrompt({ kind: 'exercise', profile: {}, reading: null, foods: [] })
  assert.doesNotMatch(exercise.user, /sample photo/, 'exercise suggestions have no photos')
})

test('cleanMeals keeps a known photo key and turns anything else into null', () => {
  const withPhoto = (photo) => meal('Chicken Tinola', [{ food_id: 'chicken', servings: 1 }], { photo })
  const meals = cleanMeals([withPhoto('tinola'), withPhoto('pizza'), withPhoto('constructor')], [], FOODS)
  assert.deepEqual(meals.map((entry) => entry.photo), ['tinola', null, null])
  assert.equal(cleanMeals([{ name: 'No photo given', foods: [{ food_id: 'rice', servings: 1 }] }], [], FOODS)[0].photo, null, 'older or incomplete answers get no photo')
})

test('a photo that shows something the person avoids is not used, under any of its names', () => {
  assert.equal(mealPhotoFor('tortang_talong', ['Eggs']), null)
  assert.equal(mealPhotoFor('fish', ['seafood']), null, 'seafood includes fish')
  assert.equal(mealPhotoFor('fish', ['shellfish']), 'fish', 'fish is not shellfish')
  assert.equal(mealPhotoFor('adobo', ['Soy']), null, 'the adobo photo shows soy sauce')
  assert.equal(mealPhotoFor('bread', ['gluten']), null)
  assert.equal(mealPhotoFor('tinola', ['manok']), null, 'an ingredient not eaten, by its Filipino name')
  assert.equal(mealPhotoFor('pinakbet', ['Peanuts', 'Shrimp']), 'pinakbet')
})

// ---- D69: a label reading whose numbers cannot be right is refused (the person retakes the photo)
// A scan as cleanLabel returns it, with only the nutrients the test is about changed.
const reading = (nutrients) => ({
  readable: true, product_name: 'X', calories: 142, carbs_g: 20, sugar_g: 4, fiber_g: 0, protein_g: 2, sodium_mg: 390, ...nutrients,
})

test('D69: a label read correctly passes the checks (the Pee Wee label, 2026-12-05)', () => {
  assert.equal(checkLabelReading(reading({})), null)
  // A label that does not print fiber, sugar, protein or sodium is still accepted: only calories and carbs are required.
  assert.equal(checkLabelReading(reading({ sugar_g: null, fiber_g: null, protein_g: null, sodium_mg: null })), null)
})

test('D69: calories or total carbohydrate not read -> "missing"', () => {
  assert.equal(checkLabelReading(reading({ calories: null })), 'missing')
  assert.equal(checkLabelReading(reading({ carbs_g: null })), 'missing')
})

test('D69: "0 kcal" on a snack is refused (the Piattos scans, 2026-12-07)', () => {
  // Every value 0: what the old server sent when Gemini could not read the numbers.
  assert.equal(checkLabelReading(reading({ calories: 0, carbs_g: 0, sugar_g: 0, fiber_g: 0, protein_g: 0, sodium_mg: 0 })), 'inconsistent')
  // 0 kcal although 24 g of carbohydrate was read.
  assert.equal(checkLabelReading(reading({ calories: 0, carbs_g: 24 })), 'inconsistent')
  // The "% Daily Value" column read as calories (11 instead of 210).
  assert.equal(checkLabelReading(reading({ calories: 11, carbs_g: 24 })), 'inconsistent')
})

test('D69: sugar or fiber more than the total carbohydrate is refused; 1 g of rounding is allowed', () => {
  assert.equal(checkLabelReading(reading({ carbs_g: 5, sugar_g: 22 })), 'inconsistent')
  assert.equal(checkLabelReading(reading({ carbs_g: 5, fiber_g: 9 })), 'inconsistent')
  assert.equal(checkLabelReading(reading({ calories: 10, carbs_g: 1, sugar_g: 1.5, protein_g: 0 })), null)
})

test('D69: real low-calorie products are not refused by mistake', () => {
  // A diet soda: 0 kcal, 0 g carbohydrate, some sodium.
  assert.equal(checkLabelReading(reading({ calories: 0, carbs_g: 0, sugar_g: 0, fiber_g: null, protein_g: 0, sodium_mg: 35 })), null)
  // Sugar-free candy: 20 g carbohydrate that is mostly sugar alcohol, only 40 kcal.
  assert.equal(checkLabelReading(reading({ calories: 40, carbs_g: 20, sugar_g: 0, protein_g: 0 })), null)
  // A fiber supplement: most of the carbohydrate is fiber, which gives few calories.
  assert.equal(checkLabelReading(reading({ calories: 20, carbs_g: 9, fiber_g: 8, sugar_g: 0, protein_g: 0 })), null)
})

test('D69: the label prompt asks Gemini to say "not readable" when calories or carbohydrate are hidden', () => {
  const { user } = buildLabelPrompt({ profile: {} })
  assert.match(user, /Calories and the Total Carbohydrate/)
  assert.match(user, /glare/)
})
