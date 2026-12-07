# Firestore Schema

**`seed.cjs` is the source of truth for exact collection/field names and casing.** This file explains
intent. Names below are lowercase for readability. If this file and seed.cjs disagree, report it.

## Existing collections (16, from the manuscript data dictionary, already seeded)
| Collection | Doc ID | Key fields |
|---|---|---|
| users | Auth UID | email, full_name, birthdate (ts), activity_level, dietary_preference, disliked_ingredients (D40), diabetes_type, location, language_preference, account_type (`self`/`minor`, D16, set once), guardian_full_name + guardian_relationship (D52: `minor` only, a copy of its Guardian_Verifications, kept equal by the rules, so a booked doctor sees the guardian; for a `minor`, full_name is the CHILD's name), phone_number (D49: doctors only, optional, `''` or `+639XXXXXXXXX`, checked by the rules; on Users so patients cannot read it), created_at, is_active |
| guardian_verifications | **the child's own Auth UID** (D16: one per pediatric account, not auto — matches the manuscript's "Minor's Own User ID") | user_id, guardian_full_name, relationship_to_minor (`parent`/`legal_guardian`/`other`), verification_status (`pending`/`approved`/`rejected`), reviewed_by, reviewed_at, rejection_reason, submitted_at |
| providers | Auth UID | email, full_name, specialty, prc_license_number, city, consultation_fee (number), is_verified, verified_by, created_at, is_active |
| admins | Auth UID | email, full_name, role (`super_admin`/`admin`), last_login, created_at |
| glucose_logs | auto | patient_id, reading_mgdl (int mg/dL), context (`before_meal`/`after_meal`), notes, logged_at, created_at, interpretation (D13: the app's names are final), edit_count (int, D44: how many times it was changed; absent = never) |
| food_database | auto (`ph-…` for the seeded Philippine foods, D32) | food_name (with its serving, e.g. "Steamed white rice (1 cup, 158 g)"), glycemic_index (0–100; 0 = no carbohydrate), category, calories (for that serving), status (`active`/`hidden`), added_by_admin_id, created_at, source (optional text: where the GI and calories came from, D32) |
| ai_suggestions | auto | user_id, suggestion_type (`chat`/`meal`/`exercise`/`risk`), prompt, response, generated_at |
| ai_suggestions_foods | auto | suggestion_id, food_id |
| nutrition_scans | auto | user_id, image_url (optional, `null` per D2), product_name, health_rating (`suitable`/`caution`/`unsuitable`), scanned_at |
| bookings | `<provider_id>_<slot as UTC yyyymmddHHmm>` (D3/plan item 4: two patients booking the same slot collide on one doc) | patient_id, provider_id, status (`pending`/`confirmed`/`completed`/`declined`/`cancelled`), payment_status (`unpaid`/`paid`/`onsite`), scheduled_at, fee, platform_commission (15% of fee, D3), created_at |
| gamification | user uid recommended | user_id, streak_count, total_points, updated_at |
| badges | auto | badge_name, badge_description, criteria |
| user_badges | auto | user_id, badge_id, earned_at |
| notifications | auto | user_id, notification_type, message, scheduled_time, is_read, sent_at (types include `wallet_update`, D62: written only by the wallet server when a doctor's wallet crosses ₱0; severity `warning` = hidden from Find a Doctor, `info` = visible again) |
| subscription_plans | auto | plan_name, price, duration_days, created_at |
| subscriptions | auto | user_id, plan_id, status (`trial`/`active`/`expired`/`cancelled`), started_at, expires_at, created_at |

## Enum convention (DECISIONS.md D6, closed 2026-09-25)
Firestore stores a lowercase **code**; the UI shows a **label** looked up in one file,
`diabeatis360-mobile/src/constants/enums.ts` (English + Filipino). Codes: `bookings.status` =
`pending` (awaiting doctor) → `confirmed` (doctor accepted) → `completed` (consultation ended), plus
`declined` (doctor rejected) and `cancelled` (patient cancelled); `bookings.payment_status` =
`unpaid | paid | onsite`; `glucose_logs` meal context = `before_meal | after_meal`;
`subscriptions.status` = `trial | active | expired | cancelled`; `bookings.consultation_status` =
`not_started | active | ended`; `users.role` = `patient | doctor`. Exception: the four onboarding profile
fields store the Figma display string itself: `activity_level` Sedentary/Light/Active/Very Active,
`dietary_preference` Everything/Vegetarian (D40: an older No Pork or Diabetic Diet is read as Everything and can no longer be written), `disliked_ingredients` text like allergies, "" for none, up to 300 characters (D40), `diabetes_type` Type 1/Type 2/Prediabetes,
`language_preference` English/Filipino.
**Glucose_Logs field names (D13, closed 2026-09-26):** the app's `patient_id`, `reading_mgdl`, `context` are final;
`seed.cjs` matches. The manuscript data dictionary still says `user_id`, `glucose_value`, `meal_context` and must be updated.

## Gaps: the graded modules need data the dictionary doesn't have
These are PROPOSALS. Confirm with the team before adding (and update the manuscript's data
dictionary + ERD so the panel sees consistency). Prefer adding fields over new collections.

| Need (module) | Proposal |
|---|---|
| Allergies (Health Profile, AI, Scanner) — objectives mention them, Users has no field | **As built:** `users.allergies` (text, 1–500 characters, comma-separated). **"None" means the person has no allergies; empty or missing means not answered yet**, and the AI features refuse until it is answered (DECISIONS.md D25). The rules refuse an empty value. |
| Notification toggles from onboarding | `users.notification_prefs: { glucose, meals, medication, exercise, hydration, appointment }` |
| Role routing / onboarding state | `users.onboarding_complete: boolean` (role is implied by which collection has the uid) |
| Booking time (Appointment, D26) | `bookings.scheduled_at` is the exact moment of a Philippine-time slot (UTC+8); a new booking must be later than the server's time (`request.time`), so the past cannot be booked. |
| Reading range (Blood Sugar, D25) | `glucose_logs.reading_mgdl` is a whole number from **20 to 600** (refused otherwise by the app and the rules; 20–39 and 401–600 ask for a check first). `users.diabetes_type` is one of `Type 1`, `Type 2`, `Prediabetes` (the old 'Pre-Diabetic' is refused; `functions/scripts/migrate-diabetes-type.js` fixes old documents). `users.birthdate` is always a timestamp. |
| Interpretation result (Blood Sugar) | `glucose_logs.interpretation: "low" \| "normal" \| "high" \| "critical"` (D40: worked out once, when the reading is saved, for the person's diabetes type, and shown from that saved value; prediabetes uses the normal ranges for people without diabetes) |
| Doctor schedule (Manage Schedule) | **As built:** `providers.available_days` (numbers, **0 = Monday … 6 = Sunday**, unlike JavaScript's `getDay()` where 0 = Sunday; the app converts with `(getDay() + 6) % 7`) and `providers.available_ranges` (`[{ start: "09:00 AM", end: "12:00 PM" }]`, Philippine time, D26). One set of hours for every working day; slots are 30 minutes (`SLOT_INTERVAL_MINUTES`, not stored). **D43 (2026-11-12):** `providers.availability_mode` (string: `always` or `custom`). `always` = Available 24/7: patients are offered every day and every half hour, and `available_days` / `available_ranges` are kept but not used. `custom`, or no value (every doctor saved before D43), = the days and hours above. Read with `toAvailabilityMode` (`constants/enums.ts`); what patients are offered is worked out in one place, `features/doctor/availability.ts` (`bookableSchedule`). The rules do not check that a booked time is inside the doctor's hours (only that it is in the future and the slot is free), so no rule changed. **D48 (2026-11-19):** `providers.weekly_hours` (map, keys `mon` … `sun`, each a list of `{ start, end }`): each working day has its own slots, e.g. `{ mon: [{ start: "09:00 AM", end: "01:00 PM" }, { start: "02:00 PM", end: "06:00 PM" }], tue: [{ start: "09:00 AM", end: "05:00 PM" }], wed: [] }`. `available_days` still says which days are open (a closed day keeps its slots). A map, not a list of lists, because Firestore cannot nest lists. A document without `weekly_hours` (saved before D48) is read as `available_ranges` on every day; `available_ranges` is no longer written. Read with `weekFromStored`, written with `weekForStore` (`features/doctor/availability.ts`). No rule changed (the Providers update rule is a deny-list of admin fields). |
| Doctor profile extras shown in Figma | `providers.years_experience` (not built). **Photo, as built (D54):** no `photo_url`; the photo is in `Profile_Photos` (below), and `providers.has_photo` (boolean) says the doctor has one, which Find a Doctor requires. **Credentials after the name, as built (D55):** `providers.credentials` (string, the approved suffix patients see, e.g. "MD, FPCP"; only an admin sets a value, and only to the doctor's request), `providers.credentials_requested` (string, what the doctor asked for, '' when nothing waits), `providers.credentials_rejection_reason` (string, the admin's reason, up to 500). Letters, spaces and `. , ( ) -`, at most 60 characters (`features/doctor/credentials.ts`, `okCredentialText` in the rules). |
| Decline reason / patient's concern (Appointment, Request Details) | **As built (D24, 2026-10-18):** on bookings, `concern` (string, optional, up to 300 characters, written by the patient when booking; admins can read it too, as with all of Bookings) and `decline_reason` (string, optional, up to 500, written by the doctor only together with `status: 'declined'`). Since D24 a booking create may hold **only** the app's fields: patient_id, provider_id, status, scheduled_at, fee, platform_commission, payment_status, payment_method, queue_number, created_at, concern. |
| Consultation summary (Appointment, Chat) | on bookings, as built: `consultation_status` (`not_started`/`active`/`ended`), `consultation_ended_at`, `consultation_ended_by` (`patient`/`doctor`). **The written summary moved to its own document, `Consultation_Notes/{bookingId}` (D22, 2026-10-17)**; it used to be `bookings.consultation_summary`. |
| Chat messages (Consultation Chat) — no table exists | top-level `Messages` collection (DECISIONS.md D8): booking_id, sender_id, sender_role, message, sent_at; optional `trend` (2026-11-19, frame "Consultation Chat"): a list of up to 7 `{ day: timestamp, average_mgdl: number or null }`, the patient's daily averages copied at the moment either person shared them with "+" → Blood sugar trend. Rules allow it only as a list of at most 7. |
| Payment + commission (Book Appointment, admin revenue) | on bookings: `payment_method`, `payment_status` (`unpaid`/`paid`/`onsite`, mocked online payment), `platform_commission` — or a `payments` collection (DECISIONS.md D3) |
| Announcements (Send Announcements) | `announcements` collection (title, message, created_by, created_at) read by both apps, or fan-out into notifications |
| Daily usage limits (Subscription) | **As built (DECISIONS.md D20, 2026-10-16): server-only `Usage_Counters`.** The first version counted today's `ai_suggestions` / `nutrition_scans`, but requests sent at the same moment all passed that check. See "Usage_Counters" below. |
| Risk prediction (D51, built 2026-11-20) | **As built:** `AI_Suggestions` with `suggestion_type: 'risk'` (one a day, written only by the server; `response` = JSON of the rule's assessment and the advice). `Usage_Counters/{day}_{uid}` gains a `risk` count (1 a day). No new collection. |
| Doctor review of AI suggestions (D67, built 2026-12-07) | **As built:** meal/exercise `AI_Suggestions` gain `review_status` (`pending`/`approved`/`rejected`; missing = from before D67 = approved), `usage_day` (the `Usage_Counters` day to refund on a rejection), `reviewed_by` (provider uid), `reviewer_name`, `reviewed_at`, `doctor_note`. `response` is written only on approval. **New collection `AI_Suggestion_Drafts/{same id as the suggestion}`**: `user_id`, `suggestion_type`, `response`, `created_at`; readable by admins and the patient's linked doctors (`canSeePatient`), never by the patient; written only by the server; deleted on approval. Notifications gain type `ai_review`. |
| Food nutrients for grounded meals (D68, built 2026-12-07) | **As built:** `Food_Database` gains `carbs_g`, `protein_g`, `fiber_g`, `sugar_g` (number per serving, 0–1000, or `null` = not known) and `fdc_id` (USDA FoodData Central id). Meal items in `AI_Suggestions.response` gain `foods: [{food_id, name, serving, servings}]` and `seasonings`; their nutrient totals may be `null`. |


## Added scope (adviser-requested, 2026-09-26) — NOT in the signed Table 24
Collections for DECISIONS.md D11 (closed; `Calls` is built). D12's `Products` was removed on 2026-11-19 with barcode scanning.

| Collection | Doc ID | Fields |
|---|---|---|
| Calls | booking_id | caller_id, callee_id, booking_id, status (`ringing`/`accepted`/`declined`/`missed`/`ended`), room (random token, 16+ chars; the server names the LiveKit room `d360-<room>` after it, D39), created_at, ended_at |

Rules intent:
- **Calls:** read/update only when `request.auth.uid` is the caller or callee AND they are that booking's
  `patient_id` / `provider_id`; create only as the caller, with `status == 'ringing'`, on a `confirmed` booking;
  no delete. A missed call is set by the caller's app after ~30 s. The `room` token is random per call, so the video room cannot be guessed from the booking id; only the two participants can read it. Calling again after a finished call reuses the same doc (a new token). Since D27 the room is also **private** on the video service's side (LiveKit since D39): knowing its name is not enough, because `/api/joinCall` hands a one-person pass only to the caller or callee of an accepted call on a confirmed booking. The pass is never written to Firestore, so the `Calls` fields and rules did not change.
- **Products:** removed (D12 reversed, 2026-11-19). There is no rule for it, so nobody can read or write it.
- **Nutrition_Scans** gained `source` (always `gemini_label`). Older scans may still carry `product_id` / `source: 'product_memory'` from the barcode feature; nothing reads them.

## Firebase Storage (DECISIONS.md D16) — NOT USED since D61 (2026-12-03)
> The guardian's ID photo moved to Firestore (`Guardian_Id_Photos`, below) because Storage needs the Blaze plan. Nothing writes to Storage now; this section is kept as history. Older test data may still carry `guardian_id_photo_url`.

The ONLY thing ever stored here is a guardian's ID photo for a pediatric account. Nutrition-label photos are
still never stored anywhere (D2) — this is a deliberate exception, because an ID photo is sensitive personal
data under the Data Privacy Act and needs real, lasting access control, unlike a food photo nobody needs back.
| Path | Rules intent |
|---|---|
| `guardian_ids/{uid}/id.jpg` | Only the account at `{uid}` may read or write it directly (owner-only path match); a JPEG under 5 MB. There is no separate admin rule here: `getDownloadURL()` returns a URL carrying its own access token, and that URL is exposed ONLY through the `Guardian_Verifications` Firestore field, which Firestore's own rules already restrict to the owner and admins — one security boundary, not two. |

## Usage_Counters — server-only daily counters (DECISIONS.md D20, production hardening, 2026-10-16)
Counts how many Gemini-backed features each person, and everyone together, used today. Only the AI server
(`functions/lib/usage.js`, Admin SDK) reads or writes it; `firestore.rules` gives every app, admins included, no
access, so nobody can reset their own count. Not on the ERD (no relationships to draw); describe it in a note.
| Doc ID | Fields | Meaning |
|---|---|---|
| `{day}` e.g. `2026-10-16` | `day`, `gemini` (number) | Everyone together: the project-wide daily cap (default 200, Vercel variable `GEMINI_DAILY_CAP`). |
| `{day}_{uid}` | `day`, `user_id`, `ai` (number), `scan` (number) | One person: Free 2 AI + 3 scans a day, Premium fair-use ceiling 30 + 30. |
`{day}` is the **Manila** calendar day (UTC+8), the day the Free limits reset on. A slot is reserved inside a Firestore
transaction before each Gemini call and given back when nothing useful came out. No index is needed (documents are read
by id). Deleting a person's account must also delete their `{day}_{uid}` documents (production hardening item 6).

## Booking privacy — `Booked_Slots`, `Care_Links`, `Consultation_Notes` (DECISIONS.md D22, 2026-10-17)
Three new collections that let bookings be private. All three are written by the app, but only in the same write as the booking they belong to, and `firestore.rules` checks that they agree with it.
| Collection | Doc ID | Fields | Who reads | Meaning |
|---|---|---|---|---|
| Booked_Slots | `<providerId>_<epoch milliseconds>` (the rules build it from the booking's doctor and time; the app cannot choose another) | provider_id, scheduled_at (timestamp), booking_id, active (bool) | any signed-in user | A doctor, a time, taken or not. **No patient information.** `active` is true exactly while the booking is `pending`, `confirmed` or `completed`; a decline or cancellation frees it in the same write. Two bookings for one doctor and time always meet at this one document, so a slot cannot be double-booked even by an app that picks its own booking ids. The time picker reads this instead of the bookings. |
| Care_Links | `<providerId>_<patientId>` | provider_id, patient_id, booking_id (the booking that justifies it), updated_at | the patient, the doctor, admins | The patient shares their health profile and blood sugar readings with ONE doctor. Made by the patient in the same write as a booking request with that doctor (manuscript UT-023: a doctor sees only patients who have a booking with them). Removed by the patient at any time, or by the doctor in the same write as a decline when the patient has no other live booking with them. |
| Consultation_Notes | booking_id | booking_id, patient_id, provider_id, summary (text, up to 5,000 characters; labelled **Diagnosis notes** since D24), advice (text, up to 2,000, optional, D24), follow_up_at (timestamp or null, optional, D24), updated_at | the patient and the doctor on that booking; an admin only while investigating a conduct report about that booking, after an `Admin_Access_Log` record (D58) | What the doctor wrote when ending the consultation, or added afterwards. It replaces `bookings.consultation_summary`. `follow_up_at` is a suggested date only; no booking is made from it. |
Reads that follow from this: a doctor's `Users/{patientId}` get and `Glucose_Logs where patient_id == {patientId}` query succeed only when `Care_Links/{doctorId}_{patientId}` exists (a query that does not name the patient is refused); `Bookings` are listed by `where patient_id ==` (patients), `where provider_id ==` (doctors) or without a filter (admins). Doctor- and patient-side code must never read another person's booking. No index is needed. Bookings made before this change have no slot or share and cannot be accepted, declined or ended; the live database is wiped before respondents, so there is nothing to migrate.

## Reading edit history — `Glucose_Logs/{logId}/Edits` (DECISIONS.md D44, 2026-11-13)
A subcollection under each reading. Written by the app only in the same write as the change it records, and `firestore.rules` checks that it agrees with it.
| Collection | Doc ID | Fields | Who reads | Meaning |
|---|---|---|---|---|
| Glucose_Logs/{logId}/Edits | `1`, `2`, `3`… (the reading's `edit_count` after that change; the rules refuse any other number) | previous_reading_mgdl, previous_context, previous_notes, reading_mgdl, context, notes, edited_at (the **server's** time) | exactly who can read the reading: the patient, admins, and a doctor with a Care_Link | One change to the reading. "previous_*" must equal what the reading said before the write and the other three what it says after. Never updated. Deleted only in the same write that deletes the reading. The first record's previous values are the reading as originally logged. |
A change to `reading_mgdl`, `context` or `notes` is refused unless the same write raises `edit_count` by one and creates the matching record, so the history cannot be skipped, faked or erased. An update may no longer change `patient_id`, `logged_at` or `created_at` (only `reading_mgdl`, `context`, `notes`, `interpretation`, `edit_count`). Readings saved before this have no `edit_count`; it counts as 0, so nothing has to be migrated.

## Family SMS alerts — `Emergency_Contacts` (DECISIONS.md D45, 2026-11-13; texted from the patient's phone since 2026-12-02)
| Collection | Doc ID | Fields | Who reads | Meaning |
|---|---|---|---|---|
| Emergency_Contacts | the patient's Auth UID | user_id, contacts (list of at most 2 maps: name (1–60 chars), relationship (optional, ≤ 30), phone (`+639XXXXXXXXX`), no repeated number), updated_at (server time) | the patient only (not doctors, not admins) | The family members the patient's own phone texts when they log a critical reading (a copy is kept on the phone so the alert works offline). An empty list turns the alerts off. Kept off `Users` because a booked doctor can read `Users`. |
`Family_Alerts` (an outcome per alert, written by the server) was removed on 2026-12-02: the phone sends the text and shows the outcome itself, and the rules now refuse the collection. The daily limit (3 a day) is kept on the phone.

## The doctor's wallet — `Wallets`, `Wallet_Transactions`, `Payout_Accounts` (DECISIONS.md D47, 2026-11-19)
| Collection | Doc ID | Fields | Who reads | Meaning |
|---|---|---|---|---|
| Wallets | the doctor's Auth UID | balance (number, pesos, may be below 0), updated_at | the doctor, admins | Written **only by the server** (`functions/lib/wallet.js`). Below 0 = commission owed on on-site consultations. |
| Wallet_Transactions | `<bookingId>_earning` / `<bookingId>_commission` for a consultation; an auto id for a top-up or withdrawal | provider_id, type (`earning` / `commission` / `topup` / `withdrawal`), amount (+ in, − out), method (patient's payment method, top-up method, or "BDO •••• 4821" for a withdrawal), booking_id (null for top-up/withdrawal), balance_after, created_at | the doctor, admins | Written **only by the server**; the fixed consultation ids make settling safe to repeat. |
| Payout_Accounts | the doctor's Auth UID | kind (`bank` / `gcash`), provider_name (a bank from the fixed list, or "GCash"), account_name (2–80 chars), last4 (exactly 4 digits), updated_at (server time) | the doctor, admins (not patients) | Where withdrawals go. Written by the **doctor**; the rules check every field, so only the last 4 digits of a number can be stored. |

Also on `Providers`: `wallet_blocked` (boolean, server-written; true while the wallet is below 0, so Find a Doctor hides the doctor and the rules refuse new bookings). No index is needed: the app reads `Wallet_Transactions where provider_id ==` and sorts on the phone.

## Report a problem — `Reports` (DECISIONS.md D51, 2026-11-20; manuscript Table 31 #6)
| Collection | Doc ID | Fields | Who reads | Meaning |
|---|---|---|---|---|
| Reports | auto (never contains `_`); a conduct report: `<bookingId>_<reporterId>` (D58, forced by the rules, so one per person per booking) | reporter_id, reporter_role (`patient` / `doctor`, must match the reporter's `Users.role`; no profile yet = `patient`), category (`app_problem` / `payment` / `account` / `doctor_conduct` / `patient_conduct` / `other`), message (10–1,000 chars), reported_user_id + booking_id (**only** for the two conduct categories: the other person on a booking the reporter is on), status (`open` = the admin's turn / `awaiting_reporter` = the admin asked the reporter something, D59 / `resolved`), created_at (server time); set by an admin: resolved_by (that admin's uid), resolved_at, and admin_reply (≤ 1,000: the single reply from before D59; new replies are in `Report_Replies`) | the reporter, admins | Written by the **reporter** (create only, must start `open`; afterwards only `awaiting_reporter` → `open` when they answer, D59) and by **admins** (only the four admin fields). Never deleted. Each admin reply and resolving also write a `Notifications` row of type `report_update` to the reporter. |

No index is needed: the app reads `Reports where reporter_id ==` and the admin sidebar badge `Reports where status ==`, both single equality filters. Known limit: the rules cannot rate-limit reports, so a person could send many; an admin sees them all in one list.

## The conversation on a report — `Report_Replies` (DECISIONS.md D59, 2026-11-25; amends D51)
| Collection | Doc ID | Fields | Who reads | Meaning |
|---|---|---|---|---|
| Report_Replies | auto | report_id (FK Reports), reporter_id (a copy of that report's reporter, checked by the rules), sender_id (who wrote it), sender_role (`admin` / `reporter`), message (1–1,000 chars), created_at (server time) | the report's reporter, admins | One message between an admin and the reporter. An admin may reply to any report and the reporter to their own, both only while the report is **not resolved**. Never edited or deleted. An admin's "Send reply" writes the reply, sets the report to `awaiting_reporter` and notifies the reporter in one batch; the reporter's answer sets it back to `open` in the same batch. |

Why a separate collection and not a list inside `Reports`: the rules can check each message (who sent it, length, server time) and forbid edits, which they cannot do item by item inside a list, and a list cannot hold a server timestamp. Why `reporter_id` is copied: the app reads all of a person's replies with one `where reporter_id ==` query, and the read rule is a plain field check. No index is needed: the app reads `Report_Replies where reporter_id ==`, the admin drawer `Report_Replies where report_id ==`; both sort on the device.

## Reviewing a reported consultation — `Admin_Access_Log` (DECISIONS.md D58, 2026-11-25; amends D8, D22, D57)
| Collection | Doc ID | Fields | Who reads | Meaning |
|---|---|---|---|---|
| Admin_Access_Log | `<bookingId>_<adminUid>` | admin_id, admin_name (must equal that admin's `Admins.full_name`), booking_id, report_id (a conduct report on that booking, `<bookingId>_<patient or doctor uid>`), first_opened_at, last_opened_at (server times), open_count (starts at 1, +1 per opening) | admins | One admin opening one reported consultation's chat and doctor's notes. It is the key: `Messages` and `Consultation_Notes` of a booking are readable by an admin only while this document exists, and it can be made only for a booking with a conduct report. Created and counted up by that admin only; never deleted. |

No index is needed: the drawer reads `Admin_Access_Log where booking_id ==` and `Messages where booking_id ==`. Known limit: the rules require the record to exist, not to be counted up on every later look, so the count is accurate only through the admin panel (which always counts).

## Profile photos — `Profile_Photos` (DECISIONS.md D54, 2026-11-22; amends D31, D49)
| Collection | Doc ID | Fields | Who reads | Meaning |
|---|---|---|---|---|
| Profile_Photos | the person's Auth UID (patient or doctor) | photo (a `data:image/jpeg;base64,…` address of a 256 × 256 JPEG, at most 200,000 characters; about 15–40 KB in practice), updated_at (server time) | a doctor's photo: any signed-in user. A patient's photo: the patient, admins, and doctors with a Care_Links share (D22) | The profile photo. Written only by its owner. A patient may delete it; a doctor can only replace it. |

Plus `Providers.has_photo` (boolean): the rules accept true only when the doctor's Profile_Photos document exists after the same write. A doctor needs it to be listed on Find a Doctor. Why not Firebase Storage: it needs the Blaze plan (D18). Why not a field on Users/Providers: Find a Doctor reads every Providers document and would download every photo, and a patient's photo has fewer readers than `Users`. No index: read by document ID.

## Guardian ID photos — `Guardian_Id_Photos` (DECISIONS.md D61, 2026-12-03; amends D16)
| Collection | Doc ID | Fields | Who reads | Meaning |
|---|---|---|---|---|
| Guardian_Id_Photos | the child's own Auth UID (same as its Guardian_Verifications doc) | photo (a `data:image/jpeg;base64,…` address, 1200 px on the longer side, at most 400,000 characters; about 100–250 KB in practice), updated_at (server time) | the child's own account and admins (never doctors) | The guardian's ID photo for a child's account. Written only by the child's own account, before the first submission or after a rejection. Never deleted. |

A verification (first or resubmitted) is accepted only with a new photo saved in the same write. Why not Storage: it needs the Blaze plan (D18). Why not a field on Guardian_Verifications: the admin's list reads every verification and would download every ID. No index: read by document ID.

## App PIN — `App_Pins` (DECISIONS.md D53, 2026-11-20; amends D42)
| Collection | Doc ID | Fields | Who reads | Meaning |
|---|---|---|---|---|
| App_Pins | the person's Auth UID (patient or doctor) | salt (32 hex chars = 16 random bytes), hash (64 hex chars, SHA-256 of `salt:PIN`), failed_attempts (integer 0–5), updated_at (server time) | **the owner only** (not doctors, not admins) | The 6-digit app PIN of the account, so it is the same on every phone and after a reinstall. The PIN itself is never stored. Written and deleted by the owner ("Forgot PIN?" / five wrong tries delete it). The phone keeps a copy in secure storage for offline unlocking. |

Why a separate collection and not a field on `Users`: doctors and admins can read `Users`, and a 6-digit PIN's hash could be guessed if anyone else could read it. No index: read by document ID.

## Indexes you'll likely need
- glucose_logs: `user_id ==` + `logged_at desc`
- bookings: `provider_id ==` + `status ==` + `scheduled_at`; `patient_id ==` + `scheduled_at desc`
- notifications: `user_id ==` + `is_read` + `sent_at desc`
When Firestore throws "The query requires an index", it prints a link — tell the user to click it
rather than guessing the index definition.

## Security rules plan (replace test mode before acceptance testing)
Test-mode rules **expire 30 days after the database was created** — after that every read/write is
denied and the app looks "broken". Write real rules in `firestore.rules` and deploy with the Firebase CLI.
Intent:
- users/{uid}: owner read/write; providers may read if they have a booking with that patient; admins read/update `is_active`.
- providers/{uid}: public read for signed-in users (directory); owner write except `is_verified`, `verified_by`, `is_active` (admin only).
- admins/{uid}: read by self; write by nobody from clients (seed script only).
- glucose_logs, nutrition_scans, ai_suggestions, gamification, subscriptions: owner (`resource.data.user_id == request.auth.uid`) + admin read; booked doctor read for glucose_logs.
- bookings: patient creates own; patient/provider on the booking read; provider updates status/summary; admin read.
- Messages: read/create only by the patient_id or provider_id of the booking named in `booking_id` (rules `get()` that booking), while status is `confirmed`; read-only once `completed`. An admin may also read (never write) the messages of a booking whose patient or doctor reported the other, after recording the opening in `Admin_Access_Log` (D58).
- food_database, badges, subscription_plans: signed-in read; admin write.
- An `isAdmin()` helper = `exists(/databases/$(database)/documents/<AdminsCollection>/$(request.auth.uid))`.
Keep rules simple enough to explain in the defense; test them with the Firebase emulator or Rules Playground.

### As implemented in `firestore.rules` (2026-09-25): where it differs from the plan above
- Field names are the app's (`patient_id`, not `user_id`, on `Glucose_Logs` and `Bookings`), because the rules must match what the app writes.
- **Bookings are private (D22, 2026-10-17):** read only by the patient, the doctor on the booking and admins. (Until then any signed-in user could read every booking, because patients queried a doctor's bookings to grey out taken times; now they read `Booked_Slots`, which holds no patient information. See "Booking privacy" below.)
- **Doctors read patient data only through a share the patient made (D22):** an admin-verified, active doctor with a confirmed email AND a `Care_Links` document from that patient (made when the patient booked that doctor). (Until then any verified doctor could read any patient's profile and readings, because rules cannot search Bookings to prove "this patient booked me".)
- **Chat** is the top-level `Messages` collection (D8): read by the booking's two parties, created only while the booking is `confirmed`, never edited or deleted.
- Notifications can be created for yourself, for the other party of a booking you are in (tagged with `related_id` = booking id), or by an admin for anyone. Since D28 a patient who logs a critical reading uses this to notify each doctor they share readings with (`Care_Links`), tagged with the booking behind that share; no field or rule changed.
- Bookings: the doctor changes status/queue/consultation fields; the patient can only pay (after confirmation), end their own confirmed consultation, or cancel. `fee` must equal the doctor's `consultation_fee` and `platform_commission` must be 15% of it. A slot whose booking was declined/cancelled can be re-booked; an active booking can never be overwritten.
- Nothing is ever deleted except a patient's own glucose logs.
- **D16 (pediatric accounts):** `Users.account_type` may be set once (create, or one later update if it was
  missing) and never changed after that — a minor account can't relabel itself `self` to skip guardian review.
  `Bookings` create/re-book is refused for a `minor` account unless its `Guardian_Verifications` doc says
  `approved`. `Guardian_Verifications` is created by the child's own account (doc id == their uid); they may
  resubmit only while it is `rejected`, and only an admin may change `verification_status`/`reviewed_by`/
  `reviewed_at`/`rejection_reason`. 21 new rules-emulator cases (182 total, 0 failed) plus 11 Storage-emulator
  cases for `storage.rules` (0 failed).
- **`Subscriptions` create is validated (D20, 2026-10-16):** it must name a real paid plan in `Subscription_Plans`
  (price > 0, `duration_days` > 0), carry exactly `user_id`, `plan_id`, `status`, `started_at`, `expires_at`,
  `created_at`, start `active`, have `started_at == request.time` (the app sends `serverTimestamp()`) and an
  `expires_at` within one day of start + the plan's length. A missing or null `expires_at`, a Free or unknown plan, an
  extra field and a client-chosen start are all refused. Cancelling (owner, `status` only) is unchanged.
  `Usage_Counters` has an explicit `allow read, write: if false`. 248 rules-emulator cases, 0 failed.
- **QA fixes, batch 1 (D46, 2026-11-19):** `Providers.consultation_fee`, whenever written (create, or a doctor's
  change), is a number from 0 to 20,000. A new `Glucose_Logs` reading needs `logged_at` as a timestamp at most
  5 minutes past `request.time`, and `created_at == request.time`. `Users.birthdate`, whenever written, is not in the
  future and fits `account_type` (18 or older for `self` or no type, under 18 for `minor`), to within two days. Only
  fields being written are checked, so an old out-of-range value does not block a person's other edits. 493
  rules-emulator cases, 0 failed.
- **Email confirmation (D21, 2026-10-16):** a `verifiedEmail()` helper (`request.auth.token.email_verified == true`, the signed
  sign-in token's claim, which nobody can fake from the app or by editing a document) is required for `Bookings` create and
  re-book, `Messages` create, `Calls` create and re-ring, and inside `isVerifiedDoctor()` (so patient profiles and readings
  need a doctor whose own email is confirmed). Deliberately **not** required: creating a `Users` or `Providers` profile (the
  admin panel's "Add Provider" writes a new doctor's profile before that doctor can open any email), anything an admin does,
  and reading your own documents. 267 rules-emulator cases, 0 failed.
