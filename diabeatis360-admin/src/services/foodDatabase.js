import { addDoc, collection, deleteDoc, doc, serverTimestamp, updateDoc } from 'firebase/firestore'

import { db } from '../firebase'

// Food Database CRUD (manuscript UT-A008-UT-A010): the Filipino food/GI list that grounds the AI meal
// prompts (functions/lib/prompts.js reads Food_Database directly). firestore.rules validates the same
// shape (GI 0-100, calories >= 0, status active/hidden) so a bad value can never reach Firestore even if
// this form were bypassed.
// D68: grams of carbs, protein, fiber and sugar in one serving (USDA FoodData Central values for the seeded foods).
// The server adds them up for each AI meal, so the AI never writes nutrition numbers. Optional: an empty box is saved as
// null ("not known"), which the app shows as "—" instead of a made-up 0. The rules accept null or 0-1000.
export const gramFields = [
  { field: 'carbs_g', key: 'carbsG', label: 'Carbs (g)' },
  { field: 'protein_g', key: 'proteinG', label: 'Protein (g)' },
  { field: 'fiber_g', key: 'fiberG', label: 'Fiber (g)' },
  { field: 'sugar_g', key: 'sugarG', label: 'Sugar (g)' },
]

function gramsOf(form) {
  const out = {}
  for (const { field, key } of gramFields) {
    const text = String(form[key] ?? '').trim()
    out[field] = text === '' ? null : Number(text)
  }
  return out
}

export const foodCategories = ['Grains', 'Protein', 'Vegetables', 'Fruits', 'Dairy', 'Beverages', 'Snacks', 'Condiments']

export function createFood(form, adminId) {
  const { name, glycemicIndex, category, calories } = form
  return addDoc(collection(db, 'Food_Database'), {
    food_name: name.trim(),
    glycemic_index: Number(glycemicIndex),
    category,
    calories: Number(calories),
    ...gramsOf(form),
    status: 'active',
    added_by_admin_id: adminId,
    created_at: serverTimestamp(),
  })
}

export function updateFood(foodId, form) {
  const { name, glycemicIndex, category, calories } = form
  return updateDoc(doc(db, 'Food_Database', foodId), {
    food_name: name.trim(),
    glycemic_index: Number(glycemicIndex),
    category,
    calories: Number(calories),
    ...gramsOf(form),
  })
}

export function setFoodStatus(foodId, status) {
  return updateDoc(doc(db, 'Food_Database', foodId), { status })
}

export function deleteFood(foodId) {
  return deleteDoc(doc(db, 'Food_Database', foodId))
}
