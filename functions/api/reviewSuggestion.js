'use strict'

// Vercel endpoint: POST /api/reviewSuggestion   { data: { suggestionId, decision: 'approve' | 'reject', note } }
// A doctor approves or rejects a patient's AI meal or exercise suggestion (DECISIONS.md D67). Same logic as the Cloud
// Function of the same name (lib/review.js). No Gemini call and no secret: it only reads and writes Firestore.

const { reviewSuggestion } = require('../lib/review')
const { makeCallable } = require('../server/callable')
const { db, verifyIdToken } = require('../server/runtime')

module.exports = makeCallable(
  ({ uid, data }) => reviewSuggestion({ db: db(), uid, suggestionId: data.suggestionId, decision: data.decision, note: data.note }),
  { verifyToken: verifyIdToken },
)
