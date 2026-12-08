'use strict'

// Vercel endpoint: POST /api/reviewSuggestion   { data: { suggestionId, decision: 'approve' | 'reject', note } }
// A verified doctor approves or rejects AI meal or exercise suggestions before the patient can see them (DECISIONS.md
// D67). Same logic as the Cloud Function of the same name (lib/handlers.js); no Gemini call, so no key is needed.

const { reviewSuggestion } = require('../lib/handlers')
const { makeCallable } = require('../server/callable')
const { db, verifyIdToken } = require('../server/runtime')

module.exports = makeCallable(
  ({ uid, data }) => reviewSuggestion({ db: db(), uid, suggestionId: data.suggestionId, decision: data.decision, note: data.note }),
  { verifyToken: verifyIdToken },
)
