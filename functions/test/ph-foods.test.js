'use strict'
// The Philippine food list (scripts/data/ph-foods.js, DECISIONS.md D32): every row must pass the same checks as
// firestore.rules and the admin form, carry its serving in the name, and say where its numbers came from.
const assert = require('node:assert/strict')
const { test } = require('node:test')

const { foods } = require('../scripts/data/ph-foods')

const CATEGORIES = ['Grains', 'Protein', 'Vegetables', 'Fruits', 'Dairy', 'Beverages', 'Snacks', 'Condiments'] // admin services/foodDatabase.js

test('every food passes the rules: name, GI 0-100, calories >= 0, a known category', () => {
  for (const food of foods) {
    assert.ok(typeof food.food_name === 'string' && food.food_name.length > 0, food.id)
    assert.ok(Number.isInteger(food.glycemic_index) && food.glycemic_index >= 0 && food.glycemic_index <= 100, `${food.id} GI`)
    assert.ok(Number.isFinite(food.calories) && food.calories >= 0, `${food.id} calories`)
    assert.ok(CATEGORIES.includes(food.category), `${food.id} category ${food.category}`)
  }
})

test('every name carries its serving, and every row names its source', () => {
  for (const food of foods) {
    assert.match(food.food_name, /\(.+\)$/, `${food.id} has no serving in its name`)
    assert.match(food.source, /^GI: /, `${food.id} source`)
    assert.match(food.source, /kcal/, `${food.id} calorie source`)
  }
})

test('D68: every food carries carbs, protein, fiber and sugar from USDA (a number, or null when USDA has none)', () => {
  for (const food of foods) {
    for (const key of ['carbs_g', 'protein_g', 'fiber_g', 'sugar_g']) {
      const value = food[key]
      assert.ok(value === null || (Number.isFinite(value) && value >= 0), `${food.id} ${key}`)
    }
    assert.ok(Number.isInteger(food.fdc_id) && food.fdc_id > 100000, `${food.id} names its USDA entry`)
    // Carbohydrate is never null for these foods, and sugar can never be more than the carbohydrate it is part of.
    assert.ok(food.carbs_g !== null, `${food.id} carbs`)
    if (food.sugar_g !== null) assert.ok(food.sugar_g <= food.carbs_g, `${food.id} sugar > carbs`)
  }
})

test('D68: the USDA anchors (per serving) match the database entries', () => {
  const byId = Object.fromEntries(foods.map((food) => [food.id, food]))
  assert.equal(byId['ph-white-rice'].carbs_g, 44.5) // FDC 168878, 28.17 g per 100 g x 158 g
  assert.equal(byId['ph-monggo'].fiber_g, 7.6) // FDC 174257
  assert.equal(byId['ph-chicken'].protein_g, 31) // FDC 171477
})

test('ids are unique and fixed (ph-...), so running the seed twice adds nothing twice', () => {
  const ids = foods.map((food) => food.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) assert.match(id, /^ph-[a-z-]+$/)
})

test('the AI prompt reads at most 40 active foods, so the list fits', () => {
  assert.ok(foods.length <= 40, `${foods.length} foods`)
})

test('a few anchor values match the cited tables', () => {
  const gi = Object.fromEntries(foods.map((food) => [food.id, food.glycemic_index]))
  assert.equal(gi['ph-white-rice'], 71)
  assert.equal(gi['ph-malagkit'], 98)
  assert.equal(gi['ph-monggo'], 31)
  assert.equal(gi['ph-kamote'], 44)
})
