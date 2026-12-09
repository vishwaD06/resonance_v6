# Wavelength — AI Matchmaker (v0.5 MVP)

Wavelength replaces endless swiping with a thoughtful, conversational AI onboarding interview, vector + LLM compatibility matching, and one curated match at a time supported by private in-app chat and a date concierge. Built on Cloud SQL (PostgreSQL with `pgvector`), Firebase Authentication with strict email verification and revocable sessions, and server-side Gemini AI.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> **Cloud SQL & Firebase Provisioning Gate**: During implementation, the app will provision a Cloud SQL PostgreSQL instance (via the Cloud SQL confirmation card) and configure Firebase Authentication. All database tables and schemas will be managed with **Drizzle ORM** (`postgresql` dialect).

- **Confirmed Scope**: Full v0.5 MVP — editorial landing & waitlist, authenticated onboarding interview, explicit preferences, one-at-a-time match reveal with AI rationale, mutual in-app chat, date concierge requests, post-date feedback logging, and an Admin/Ops console.
- **Confirmed Backend Stack**: Cloud SQL (PostgreSQL + `pgvector` extension for vector similarity) paired with Firebase Authentication and server-side `@google/genai` (`gemini-4-hydrogen` for conversation, structured trait extraction, re-ranking, and rationale generation; `gemini-embedding-2` for personality embeddings).
- **Confirmed Aesthetic**: Warm editorial minimalism with an ivory canvas, soft alabaster surfaces, deep espresso ink, and terracotta reserved strictly for primary actions.
- **Confirmed Connection Flow**: Mutual match acceptance unlocks an in-app private chat thread alongside a Date Concierge tab for coordinating time and venue logistics.

> [!NOTE]
> **Firebase Email/Password Provider Notice**: AI Studio automatically provisions Google Sign-In for Firebase Auth. To test Email + Password sign-up and verification emails in addition to Google Sign-In, the **Email/Password** sign-in method must be enabled in your Firebase Console (`Authentication > Sign-in method`). The login screen will support both methods seamlessly and surface a clear prompt if Email/Password is not yet toggled on in the console.

---

## 1. Overview & Core Concept

- **What It Does**: Guides members through an adaptive, multi-turn AI interview instead of static bio forms, distills their values and communication style into structured traits and semantic embeddings, filters by hard preferences, and delivers one high-conviction match at a time with a tailored explanation.
- **Target Audience**: Singles seeking intentional, curated introductions without swipe fatigue, alongside internal matchmaker/concierge ops managing safety and first-date logistics.
- **Key Value**: Decouples structured preference filtering from semantic compatibility, enforces verified identities and revocable sessions on every API boundary, and logs every match outcome (`interactions`) from day one.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Editorial Landing & Entry**: Visitors see the Wavelength proposition, the three-step matching methodology (`01. Conversational Interview`, `02. Compatibility Engine`, `03. Curated Introduction`), and an inline waitlist / sign-in call to action.
2. **Authentication, Email Verification & Session Controls**:
   - Users register or sign in via **Email + Password** or **Google Sign-In** (`signInWithPopup`), with a **"Keep me signed in"** persistence selector (`local` vs. `session` persistence) and password-reset support.
   - Email/password sign-ups immediately receive a verification email. Until `email_verified` is confirmed, protected workspace views and API endpoints remain gated behind a **Verify Your Email** screen with resend cooldown and one-click status refresh.
   - Inside Account & Security, members can inspect active session status and click **Sign Out All Devices** to revoke refresh tokens server-side.
3. **Onboarding Interview & Preferences**:
   - Verified members enter a calm, distraction-free chat interface where the AI interviewer conducts an adaptive 6–8 turn conversation.
   - Upon completion, the system extracts structured traits (values, communication cadence, life rhythm, relationship goals), generates a personality vector, and directs the user to set explicit **Preferences** (age range, distance, intent, dealbreakers).
4. **Match Reveal, Private Chat & Date Concierge**:
   - Members receive **one curated match card at a time** featuring an editorial summary, shared-values highlights, and the AI-written **"Why You Matched"** rationale.
   - Selecting **Accept Introduction** notifies/awaits the other member; **Pass** records structured feedback and returns the member to the queue.
   - Once mutual, the workspace unlocks **Private Chat** (with an optional email-handoff intro preview) and **Date Concierge** (neighborhood, atmosphere, and availability proposals), followed by a **Post-Date Feedback** prompt.
5. **Admin / Ops Console**:
   - Role-gated to the designated admin email; enables reviewing member readiness, triggering the matching pipeline, moderating reported profiles, and fulfilling Date Concierge venue/time proposals.

### Visual Identity & Theme

- **Aesthetic Direction**: Warm editorial minimalism — unhurried magazine-inspired pacing, generous whitespace, hairline dividers (`1px solid rgba(28, 25, 23, 0.08)`), and calm single-elevation surfaces rather than dense card grids.
- **Color Palette & 60-30-10 Discipline**:
  - *60% Neutral Canvas* (`--background`): Warm Ivory (`#FAF7F2`)
  - *30% Structural Surfaces* (`--surface`): Soft Alabaster (`#F2ECE1`) and crisp Paper White (`#FFFFFF`), with Charcoal Espresso (`#1C1917`) primary ink and Warm Taupe (`#6B625B`) muted text
  - *10% Focused Accent* (`--primary`): Deep Terracotta (`#B84A39`, hover `#9E3C2D`) used strictly on primary CTAs, active tabs, and focus rings; semantic states (Verified Emerald `#1E6B4B`, Pending Amber `#B45309`, Error Crimson `#B91C1C`) always paired with explicit text labels
- **Typography & Hierarchy**:
  - *Display & Editorial Headings*: `Fraunces` (Regular 400 / SemiBold 600) with `text-wrap: balance` and tight display tracking (`clamp(2.25rem, 4vw, 3.75rem)` on hero)
  - *Body & Interactive UI*: `Plus Jakarta Sans` (15–16px, 1.6 line-height, 65–75ch measure)
  - *Metrics & Timestamps*: `IBM Plex Mono` with `tabular-nums`
  - *Zero-Pill Discipline*: Metadata (age, city, member status, timestamps) renders as unboxed inline prose separated by `·` rather than pill badges or floating status dots
- **Top Bar Contract & Viewport Layout**:
  - Single-row, three-zone header (`gap-8`): single-line `Wavelength` wordmark on the left, 4 concise single-line text links (`How It Works`, `Interview`, `Matches`, `Concierge` or contextual workspace links) in the center, and 1 primary action (`Sign In` or Account menu) on the right
  - Desktop-first 1440px grid (`1120px` centered editorial container or workspace split with a `260px` navigation rail for authenticated members and ops)
- **Visual Assets**: Generated in a single parallel batch during implementation (hero editorial dining/conversation scene, curated date venue vignette, and refined portrait/lifestyle editorial imagery) with resilient CSS fallback frames.
- **Interactive Feedback & Motion**: Micro-interactions settle within `150–200ms` using `cubic-bezier(0.16, 1, 0.3, 1)` on compositor-only properties (`transform`, `opacity`), plus clear loading skeletons, empty states, and inline validation feedback.

---

## 3. Key Product Decisions & Trade-Offs

- **Authentication & Session Architecture**:
  - *Chosen Approach*: Firebase Authentication (`Email/Password` + `Google Sign-In`) with in-memory ID tokens sent via `Authorization: Bearer`, server-side verification (`checkRevoked: true`), and mandatory `email_verified === true` enforcement on all protected API routes.
  - *Why*: Eliminates `localStorage` token exposure, enforces real email verification at the API boundary, supports instant server-side session revocation ("Sign out all devices"), and integrates cleanly with Cloud SQL user records synced by Firebase `uid`.
  - *Alternatives Considered*: Custom `express-session` + homegrown SMTP verification tokens — rejected because Firebase Auth handles salted hashing, verification links, password resets, and token rotation reliably without custom crypto maintenance.
- **Matching Pipeline & Vector Search**:
  - *Chosen Approach*: Two-stage hybrid matching in Cloud SQL — SQL hard-filtering on `preferences`, followed by `pgvector` cosine similarity (`gemini-embedding-2` vectors) for the top 20 candidates, and `gemini-4-hydrogen` re-ranking + rationale synthesis for the single best match.
  - *Why*: Hard filters stay deterministic and auditable, vector search scales cleanly, and keeping interview extraction decoupled from ranking lets us tune matching prompts or train a future learned ranker on `interactions` without re-interviewing users.
  - *Alternatives Considered*: Pure keyword/filter matching or running LLM scoring across all users — rejected as either too shallow or too slow/costly.
- **Concierge & Messaging in MVP**:
  - *Chosen Approach*: Real database-backed in-app chat (with clean polling) plus a human-operated Admin Concierge queue for date venue/time proposals, alongside a generated email-handoff preview.
  - *Why*: Validates the core matching and first-date loop immediately without external email-webhook or restaurant-booking API dependencies.

---

## 4. Technical Architecture & Data Strategy

### System Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                        Browser Client (React)                        │
│  ┌──────────────┐  ┌───────────────┐  ┌───────────────────────────┐  │
│  │ Auth & Email │  │ AI Onboarding │  │ Match Reveal, Private Chat│  │
│  │ Verify Gate  │  │ Interview UI  │  │ Date Concierge & Ops View │  │
│  └──────┬───────┘  └───────┬───────┘  └─────────────┬─────────────┘  │
└─────────┼──────────────────┼────────────────────────┼────────────────┘
          │ Firebase SDK     │ HTTPS + Bearer ID Token (in-memory)
          ▼                  ▼
┌───────────────────┐  ┌───────────────────────────────────────────────┐
│ Firebase Auth     │  │          Express API Server (server.ts)       │
│ - Email/Password  │  │  ┌─────────────────────────────────────────┐  │
│ - Google OAuth    │  │  │ Auth Middleware (verifyIdToken +        │  │
│ - Email Verify    │  │  │ checkRevoked + email_verified + RBAC)   │  │
│ - Token Refresh   │  │  └────────────────────┬────────────────────┘  │
└───────────────────┘  │                       │                       │
                       │    ┌──────────────────┼──────────────────┐    │
                       │    ▼                  ▼                  ▼    │
                       │ ┌────────┐     ┌─────────────┐    ┌────────┐  │
                       │ │ Gemini │     │  Matching   │    │Chat &  │  │
                       │ │ Service│     │  Pipeline   │    │Concierg│  │
                       │ └───┬────┘     └──────┬──────┘    └───┬────┘  │
                       └─────┼─────────────────┼───────────────┼───────┘
                             │                 │               │
                             ▼                 ▼               ▼
               ┌──────────────────┐   ┌────────────────────────────────┐
               │   Gemini API     │   │    Cloud SQL (PostgreSQL)      │
               │ - gemini-4-      │   │  - Drizzle ORM + pg.Pool       │
               │   hydrogen       │   │  - pgvector cosine similarity  │
               │ - gemini-        │   │  - users, profiles, prefs,     │
               │   embedding-2    │   │    interview_turns, matches,   │
               └──────────────────┘   │    messages, concierge, logs   │
                                      └────────────────────────────────┘
```

### Data Model & State

- **`users`**: `id`, `uid` (Firebase UID, unique), `email`, `displayName`, `emailVerified`, `role` (`member` | `admin`), `status` (`active` | `waitlist` | `paused`), `createdAt`.
- **`profiles`**: `userId` (FK), `age`, `city`, `gender`, `bioSummary`, `structuredTraits` (JSONB: values, communication style, lifestyle, attachment cues), `embedding` (`vector` via `pgvector`), `interviewCompleted`.
- **`preferences`**: `userId` (FK), `minAge`, `maxAge`, `preferredGenders` (JSONB), `maxDistanceKm`, `relationshipIntent`, `dealbreakers` (JSONB).
- **`interview_turns`**: `id`, `userId` (FK), `turnIndex`, `role` (`user` | `assistant`), `content`, `createdAt`.
- **`matches`**: `id`, `userAId`, `userBId`, `similarityScore`, `rationale`, `highlights` (JSONB), `status` (`pending` | `a_accepted` | `b_accepted` | `mutual` | `passed`), `createdAt`.
- **`messages`**: `id`, `matchId` (FK), `senderId` (FK), `body`, `createdAt`.
- **`concierge_requests`**: `id`, `matchId` (FK), `requesterId` (FK), `neighborhood`, `vibe`, `availability`, `proposedVenue`, `proposedTime`, `status` (`requested` | `proposed` | `confirmed`).
- **`interactions`**: `id`, `matchId` (FK), `userId` (FK), `eventType` (`accept` | `pass` | `first_message` | `date_feedback`), `rating`, `notes`, `createdAt`.

### Interactive Component & State Mapping

- **Auth & Verification Gate**: Sign-up/login form -> Firebase Auth -> on unverified email, renders Verification Gate with resend timer and refresh handler; once `email_verified` is true, calls user-sync endpoint to upsert the Cloud SQL `users` record and load onboarding status.
- **Interview Canvas**: Submits message -> disables input + shows typing indicator -> server appends turn, calls `gemini-4-hydrogen`, persists reply; when ready, triggers **Complete Interview** -> structured JSON extraction + `gemini-embedding-2` vector generation -> navigates to Preferences.
- **Match Reveal & Chat/Concierge**: Fetches active match -> displays rationale -> **Accept** / **Pass** mutates `matches` + logs `interactions`; on `mutual`, unlocks **Private Chat** composer and **Date Concierge** proposal form.
- **Admin Ops Console**: Lists verified members and concierge requests -> **Run Matching Cycle** executes the 4-stage pipeline across eligible profiles and surfaces newly generated matches; concierge editor updates venue/time status.

### Security Safeguards

- All Gemini API calls (`GEMINI_API_KEY`) and Cloud SQL credentials (`SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`) remain strictly on the Express server and are never exposed to client bundles.
- Every protected `/api/*` endpoint verifies the Firebase ID token (`checkRevoked: true`), enforces `email_verified === true`, scopes reads/writes to the authenticated user's ownership, and uses parameterized Drizzle ORM queries.
- Admin/Ops endpoints verify `role === 'admin'` on the server (bootstrapped safely from the workspace owner's verified email) and validate all inputs before database writes.
