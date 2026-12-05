'use strict'
// Pure-logic tests for the AI prompts and the cleaning of model output. Run: npm test (inside functions/)
const assert = require('node:assert/strict')
const { test } = require('node:test')

const {
  buildLabelPrompt, buildRecommendationPrompt, cleanExercises, cleanLabel, cleanMeals, containsAllergen, dislikedIngredients, mealPhotoFor, mealSchema, parseAllergens,
  LABEL_NUTRIENTS, labelSchema, SYSTEM_RULES, TYPE_GUIDANCE,
} = require('../lib/prompts')
const { MEAL_PHOTO_KEYS } = require('../lib/meal-photos')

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
    foods: [{ food_name: 'Brown Rice', glycemic_index: 68, category: 'Grains', calories: 110 }],
  })
  assert.match(user, /Type 2/)
  assert.match(user, /peanuts, shellfish/)
  // An old 'No Pork' answer (D40): the diet is Everything and pork is among the ingredients not eaten.
  assert.match(user, /Dietary preference: Everything/)
  assert.match(user, /do not eat \(never use\): pork/)
  assert.ok(user.includes(TYPE_GUIDANCE['Type 2'].meal), 'the Type 2 advice for meals')
  assert.match(user, /190 mg\/dL after a meal/)
  assert.match(user, /Filipino \(Tagalog\)/)
  assert.match(user, /Brown Rice \(GI 68/)
  assert.match(system, /NEVER diagnose/)
  assert.match(system, /insulin or drug doses/)
  assert.match(system, /MUST avoid every allergen/)
  assert.match(system, /leave out every ingredient the user says they do not eat/)
  assert.equal(system, SYSTEM_RULES)
})

test('the exercise prompt forbids strenuous exercise when low', () => {
  const { user } = buildRecommendationPrompt({ kind: 'exercise', profile: {}, reading: null, foods: [] })
  assert.match(user, /Never suggest strenuous exercise if the latest reading is low/)
  assert.match(user, /none recorded yet/)
})

test('cleanMeals drops any meal that mentions a declared allergen', () => {
  const meals = cleanMeals([
    { name: 'Chicken Tinola', tagline: 'Light soup', calories: 250, protein_g: 28, carbs_g: 12, fiber_g: 3, sugar_g: 4, insight: 'ok', ingredients: ['chicken', 'papaya', 'ginger'] },
    { name: 'Kare-kare', tagline: 'Stew', calories: 500, protein_g: 30, carbs_g: 30, fiber_g: 4, sugar_g: 5, insight: 'ok', ingredients: ['oxtail', 'peanut sauce'] },
    { name: 'Sinigang na Hipon', tagline: 'Sour soup', calories: 200, protein_g: 20, carbs_g: 10, fiber_g: 2, sugar_g: 3, insight: 'ok', ingredients: ['shrimp', 'tamarind'] },
  ], ['peanut', 'shrimp'])
  assert.deepEqual(meals.map((meal) => meal.name), ['Chicken Tinola'])
})

test('cleanMeals clamps numbers and ignores malformed entries', () => {
  const meals = cleanMeals([{ name: 'Test', calories: -5, protein_g: 'abc', carbs_g: 99999, fiber_g: 2, sugar_g: 1, ingredients: 'not-a-list' }, null, { tagline: 'no name' }], [])
  assert.equal(meals.length, 1)
  assert.equal(meals[0].calories, 0)
  assert.equal(meals[0].protein_g, 0)
  assert.equal(meals[0].carbs_g, 500)
  assert.deepEqual(meals[0].ingredients, [])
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
  const meal = (name, ingredients) => ({ name, tagline: 't', calories: 300, protein_g: 20, carbs_g: 30, fiber_g: 4, sugar_g: 3, insight: 'ok', ingredients })
  const meals = cleanMeals([
    meal('Ginisang Ampalaya', ['bitter gourd', 'egg', 'tomato']),
    meal('Lechon Kawali', ['liempo', 'salt']),
    meal('Chicken Tinola', ['chicken', 'papaya', 'ginger']),
  ], ['bitter gourd', 'pork'])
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
  assert.deepEqual(mealSchema.properties.items.items.properties.photo.enum, MEAL_PHOTO_KEYS)
  assert.ok(mealSchema.properties.items.items.required.includes('photo'))
  const exercise = buildRecommendationPrompt({ kind: 'exercise', profile: {}, reading: null, foods: [] })
  assert.doesNotMatch(exercise.user, /sample photo/, 'exercise suggestions have no photos')
})

test('cleanMeals keeps a known photo key and turns anything else into null', () => {
  const meal = (photo) => ({ name: 'Chicken Tinola', tagline: 't', calories: 250, protein_g: 28, carbs_g: 12, fiber_g: 3, sugar_g: 4, insight: 'ok', ingredients: ['chicken'], photo })
  const meals = cleanMeals([meal('tinola'), meal('pizza'), meal('constructor')], [])
  assert.deepEqual(meals.map((entry) => entry.photo), ['tinola', null, null])
  assert.equal(cleanMeals([{ name: 'No photo given', ingredients: [] }], [])[0].photo, null, 'older or incomplete answers get no photo')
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
