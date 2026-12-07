'use strict'
// Popular Philippine foods for Food_Database (DECISIONS.md D32). The AI meal prompt reads this list
// (functions/lib/prompts.js: "name (GI, category, kcal)"), so each name carries its serving size: "kcal" alone would be
// meaningless. The admin panel can edit, hide or delete any of them later (Content > Food Database).
//
// Where the numbers come from (each row's `source` says which):
//   GI_2008   Atkinson, Foster-Powell & Brand-Miller, "International Tables of Glycemic Index and Glycemic Load Values:
//             2008", Diabetes Care 31(12):2281-3, Table A1 (glucose = 100). Rows marked (Philippines) were tested in
//             the Philippines (FNRI-DOST studies).
//   PH_2026   "Determination of glycemic index and load of commercially available non-pigmented and pigmented rice
//             varieties in the Philippines", Scientific Reports (2026): white rice GI 71.
//   ESTIMATE  Non-starchy vegetable: too little carbohydrate to measure a GI, so it is stored as 15 (low) and marked
//             as an estimate, not a measurement.
//   NO_CARB   Meat, fish, egg, tofu: no (or almost no) carbohydrate, so GI does not apply; stored as 0.
//   kcal      USDA FoodData Central (SR Legacy) per-100 g values, scaled to the serving; approximate.
//   carbs_g, protein_g, fiber_g, sugar_g (DECISIONS.md D68): USDA FoodData Central SR Legacy (April 2018 release), the
//             entry named by `fdc_id` (look it up at fdc.nal.usda.gov/fdc-app.html#/food-details/<fdc_id>), per-100 g
//             values scaled to the serving in the name and rounded to 0.1 g. null = USDA has no value for that food;
//             the app then shows "—", never a guess. The only filled-in value: a food with 0 g carbohydrate has 0 g sugar
//             (sugar is part of carbohydrate). The AI meal suggestions take every number from these rows (D68), so
//             Gemini never makes up nutrition. Corn uses 100 g for "1 medium ear", like its calories.
// GI is per food, not per serving. A dietitian or the adviser should still review the list (DECISIONS.md D32).

const GI_2008 = 'GI: International Tables of GI 2008 (Atkinson et al., Diabetes Care)'
const PH_2026 = 'GI: Philippine commercial white rice, Scientific Reports 2026'
const ESTIMATE = 'GI: estimated (non-starchy vegetable, not measured)'
const NO_CARB = 'GI: not applicable (no carbohydrate)'
const KCAL = 'kcal: USDA FoodData Central, approximate'

const foods = [
  // Rice, bread, noodles, corn, oats
  { id: 'ph-white-rice', food_name: 'Steamed white rice (1 cup, 158 g)', glycemic_index: 71, category: 'Grains', calories: 205, carbs_g: 44.5, protein_g: 4.3, fiber_g: 0.6, sugar_g: 0.1, fdc_id: 168878, source: `${PH_2026}; ${KCAL}` },
  { id: 'ph-brown-rice', food_name: 'Brown rice (1 cup, 195 g)', glycemic_index: 58, category: 'Grains', calories: 218, carbs_g: 45.8, protein_g: 4.5, fiber_g: 3.5, sugar_g: null, fdc_id: 168875, source: `${GI_2008}, brown IR42 rice boiled (Philippines); ${KCAL}` },
  { id: 'ph-malagkit', food_name: 'Malagkit / glutinous rice (1 cup, 174 g)', glycemic_index: 98, category: 'Grains', calories: 169, carbs_g: 36.7, protein_g: 3.5, fiber_g: 1.7, sugar_g: 0.1, fdc_id: 169711, source: `${GI_2008}, glutinous white rice; ${KCAL}` },
  { id: 'ph-bihon', food_name: 'Bihon / rice noodles, cooked (1 cup, 176 g)', glycemic_index: 41, category: 'Grains', calories: 190, carbs_g: 42.3, protein_g: 3.2, fiber_g: 1.8, sugar_g: 0.1, fdc_id: 168914, source: `${GI_2008}, IR42 rice noodles (Philippines); ${KCAL}` },
  { id: 'ph-pandesal', food_name: 'Pandesal (1 piece, 35 g)', glycemic_index: 75, category: 'Grains', calories: 100, carbs_g: 18.2, protein_g: 3.8, fiber_g: 0.7, sugar_g: 1.9, fdc_id: 172793, source: 'GI: estimated from white wheat bread 71-77, International Tables of GI 2008; kcal: approximate white bread roll' },
  { id: 'ph-oatmeal', food_name: 'Oatmeal cooked in water (1 cup, 234 g)', glycemic_index: 55, category: 'Grains', calories: 166, carbs_g: 28.1, protein_g: 5.9, fiber_g: 4, sugar_g: 0.6, fdc_id: 173905, source: `${GI_2008}, rolled-oat porridge 49-63; ${KCAL}` },
  { id: 'ph-mais', food_name: 'Boiled corn on the cob (1 medium ear)', glycemic_index: 48, category: 'Grains', calories: 96, carbs_g: 21, protein_g: 3.4, fiber_g: 2.4, sugar_g: 4.5, fdc_id: 169999, source: `${GI_2008}, sweet corn on the cob, boiled; ${KCAL}` },

  // Root crops and vegetables
  { id: 'ph-kamote', food_name: 'Boiled kamote / sweet potato (1 medium, 130 g)', glycemic_index: 44, category: 'Vegetables', calories: 100, carbs_g: 23, protein_g: 1.8, fiber_g: 3.3, sugar_g: 7.5, fdc_id: 168484, source: `${GI_2008}, sweet potato boiled (baked or roasted is much higher); ${KCAL}` },
  { id: 'ph-gabi', food_name: 'Boiled gabi / taro (1 cup, 132 g)', glycemic_index: 54, category: 'Vegetables', calories: 187, carbs_g: 45.7, protein_g: 0.7, fiber_g: 6.7, sugar_g: 0.6, fdc_id: 168486, source: `${GI_2008}, taro peeled, boiled; ${KCAL}` },
  { id: 'ph-kalabasa', food_name: 'Boiled kalabasa / squash (1 cup, 245 g)', glycemic_index: 66, category: 'Vegetables', calories: 49, carbs_g: 12, protein_g: 1.8, fiber_g: 2.7, sugar_g: 5.1, fdc_id: 168449, source: `${GI_2008}, pumpkin (Cucurbita moschata); ${KCAL}` },
  { id: 'ph-kangkong', food_name: 'Kangkong, cooked (1 cup, 98 g)', glycemic_index: 15, category: 'Vegetables', calories: 20, carbs_g: 3.6, protein_g: 2, fiber_g: 1.9, sugar_g: null, fdc_id: 169302, source: `${ESTIMATE}; ${KCAL}` },
  { id: 'ph-ampalaya', food_name: 'Ampalaya / bitter gourd, cooked (1 cup, 124 g)', glycemic_index: 15, category: 'Vegetables', calories: 24, carbs_g: 5.4, protein_g: 1, fiber_g: 2.5, sugar_g: 2.4, fdc_id: 168394, source: `${ESTIMATE}; ${KCAL}` },
  { id: 'ph-malunggay', food_name: 'Malunggay leaves (1 cup, 21 g)', glycemic_index: 15, category: 'Vegetables', calories: 13, carbs_g: 1.7, protein_g: 2, fiber_g: 0.4, sugar_g: null, fdc_id: 168416, source: `${ESTIMATE}; ${KCAL}` },
  { id: 'ph-pechay', food_name: 'Pechay, cooked (1 cup, 170 g)', glycemic_index: 15, category: 'Vegetables', calories: 20, carbs_g: 3, protein_g: 2.7, fiber_g: 1.7, sugar_g: 1.4, fdc_id: 170391, source: `${ESTIMATE}; ${KCAL}` },
  { id: 'ph-okra', food_name: 'Okra, cooked (1 cup, 160 g)', glycemic_index: 15, category: 'Vegetables', calories: 35, carbs_g: 7.2, protein_g: 3, fiber_g: 4, sugar_g: 3.8, fdc_id: 169261, source: `${ESTIMATE}; ${KCAL}` },
  { id: 'ph-talong', food_name: 'Talong / eggplant, cooked (1 cup, 99 g)', glycemic_index: 15, category: 'Vegetables', calories: 35, carbs_g: 8.6, protein_g: 0.8, fiber_g: 2.5, sugar_g: 3.2, fdc_id: 169229, source: `${ESTIMATE}; ${KCAL}` },
  { id: 'ph-sitaw', food_name: 'Sitaw / string beans, cooked (1 cup, 104 g)', glycemic_index: 15, category: 'Vegetables', calories: 49, carbs_g: 9.5, protein_g: 2.6, fiber_g: null, sugar_g: null, fdc_id: 169223, source: `${ESTIMATE}; ${KCAL}` },
  { id: 'ph-sayote', food_name: 'Sayote / chayote, cooked (1 cup, 160 g)', glycemic_index: 15, category: 'Vegetables', calories: 38, carbs_g: 8.1, protein_g: 1, fiber_g: 4.5, sugar_g: 3, fdc_id: 170403, source: `${ESTIMATE}; ${KCAL}` },

  // Beans, tofu, fish, meat, egg
  { id: 'ph-monggo', food_name: 'Monggo / mung beans, boiled (1/2 cup, 100 g)', glycemic_index: 31, category: 'Protein', calories: 105, carbs_g: 19.2, protein_g: 7, fiber_g: 7.6, sugar_g: 2, fdc_id: 174257, source: `${GI_2008}, mung bean soaked, boiled (Philippines); ${KCAL}` },
  { id: 'ph-kadyos', food_name: 'Kadyos / pigeon peas, boiled (1/2 cup, 84 g)', glycemic_index: 22, category: 'Protein', calories: 102, carbs_g: 19.5, protein_g: 5.7, fiber_g: 5.6, sugar_g: null, fdc_id: 172437, source: `${GI_2008}, pigeon pea soaked, boiled (Philippines); ${KCAL}` },
  { id: 'ph-tokwa', food_name: 'Tokwa / firm tofu (100 g)', glycemic_index: 0, category: 'Protein', calories: 144, carbs_g: 2.8, protein_g: 17.3, fiber_g: 2.3, sugar_g: null, fdc_id: 172475, source: `${NO_CARB}; ${KCAL}` },
  { id: 'ph-egg', food_name: 'Boiled egg (1 large, 50 g)', glycemic_index: 0, category: 'Protein', calories: 78, carbs_g: 0.6, protein_g: 6.3, fiber_g: 0, sugar_g: 0.6, fdc_id: 173424, source: `${NO_CARB}; ${KCAL}` },
  { id: 'ph-chicken', food_name: 'Grilled chicken breast, skinless (100 g)', glycemic_index: 0, category: 'Protein', calories: 165, carbs_g: 0, protein_g: 31, fiber_g: 0, sugar_g: 0, fdc_id: 171477, source: `${NO_CARB}; ${KCAL}` },
  { id: 'ph-bangus', food_name: 'Bangus / milkfish, grilled (100 g)', glycemic_index: 0, category: 'Protein', calories: 190, carbs_g: 0, protein_g: 26.3, fiber_g: 0, sugar_g: 0, fdc_id: 171995, source: `${NO_CARB}; ${KCAL}` },
  { id: 'ph-tilapia', food_name: 'Tilapia, grilled (100 g)', glycemic_index: 0, category: 'Protein', calories: 128, carbs_g: 0, protein_g: 26.2, fiber_g: 0, sugar_g: 0, fdc_id: 175177, source: `${NO_CARB}; ${KCAL}` },

  // Fruit
  { id: 'ph-lakatan', food_name: 'Lakatan banana (1 medium, 100 g)', glycemic_index: 60, category: 'Fruits', calories: 89, carbs_g: 22.8, protein_g: 1.1, fiber_g: 2.6, sugar_g: 12.2, fdc_id: 173944, source: `${GI_2008}, ripe banana (mean of 47, 62, 70); ${KCAL}` },
  { id: 'ph-saba', food_name: 'Saba banana, boiled (1 piece, 100 g)', glycemic_index: 68, category: 'Fruits', calories: 116, carbs_g: 29.2, protein_g: 1.1, fiber_g: 2.6, sugar_g: 2.3, fdc_id: 168216, source: `${GI_2008}, plantain (the higher listed value, chosen to be careful); ${KCAL}` },
  { id: 'ph-mango', food_name: 'Ripe mango (1 cup sliced, 165 g)', glycemic_index: 51, category: 'Fruits', calories: 99, carbs_g: 24.7, protein_g: 1.4, fiber_g: 2.6, sugar_g: 22.5, fdc_id: 169910, source: `${GI_2008}, mango raw; ${KCAL}` },
  { id: 'ph-papaya', food_name: 'Papaya (1 cup cubes, 145 g)', glycemic_index: 56, category: 'Fruits', calories: 62, carbs_g: 15.7, protein_g: 0.7, fiber_g: 2.5, sugar_g: 11.3, fdc_id: 169926, source: `${GI_2008}, papaya raw; ${KCAL}` },
  { id: 'ph-pineapple', food_name: 'Pineapple (1 cup chunks, 165 g)', glycemic_index: 66, category: 'Fruits', calories: 83, carbs_g: 21.6, protein_g: 0.9, fiber_g: 2.3, sugar_g: 16.3, fdc_id: 169124, source: `${GI_2008}, pineapple raw; ${KCAL}` },
  { id: 'ph-watermelon', food_name: 'Watermelon (1 cup diced, 152 g)', glycemic_index: 72, category: 'Fruits', calories: 46, carbs_g: 11.5, protein_g: 0.9, fiber_g: 0.6, sugar_g: 9.4, fdc_id: 167765, source: `${GI_2008}, watermelon raw; ${KCAL}` },
]

module.exports = { foods }
