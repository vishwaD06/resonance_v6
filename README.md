# Resonance — Curated AI Matchmaking Platform

Resonance is a full-stack curated matchmaking web application built with React, TypeScript, Tailwind CSS, Express, Firebase Authentication & Cloud Firestore, and the Groq API (`openai/gpt-oss-120b` / `openai/gpt-oss-20b` with automatic model discovery fallback). Rather than photo swiping, members verify their email, complete a conversational AI onboarding interview, configure deterministic hard preferences, and receive one curated match at a time with a grounded compatibility rationale.

## Core Architecture

- **Frontend (`src/`)**: React 19 + TypeScript + Vite SPA styled in a Neo-Brutalist design system (`Cabinet Grotesk` display typography, `Satoshi` body prose, `IBM Plex Mono` telemetry, `#ffe17c` / `#171e19` / `#b7c6c2` surfaces, `2px` solid borders, and hard offset shadows).
- **Backend (`server.ts`)**: Express server serving Vite middleware in dev (and `dist/` in production) on port `3000`, verifying Firebase ID tokens + `email_verified` claims via `firebase-admin/auth`, and proxying Groq AI API calls:
  - `GET /api/health` — Service health and active AI provider probe
  - `POST /api/interview/turn` — Multi-turn conversational interview (`openai/gpt-oss-20b` / `openai/gpt-oss-120b`)
  - `POST /api/interview/extract` — Structured trait extraction (`openai/gpt-oss-120b`) + 256-dim semantic trait vector
  - `POST /api/matching/rerank` — Top candidate re-ranking + *"Why You Matched"* rationale (`openai/gpt-oss-120b`)
  - `POST /api/concierge/suggest` — AI-assisted date venue & timing ideas (`openai/gpt-oss-120b`)
- **Database & Auth (`firebase-blueprint.json`, `firestore.rules`)**:
  - Firebase Auth (Email/Password + Google Sign-In) with mandatory email verification gate and selectable persistence (`local` vs. tab `session`).
  - Live session tracking and remote single/all-device revocation (`users/{uid}/sessions` + `sessionMinAuthTime`).
  - PII isolation between `/users/{uid}` and public non-PII `/profiles/{uid}`.
  - Master-gated mutual chat (`/matches/{matchId}/messages`), Date Concierge requests (`/conciergeRequests`), post-date feedback (`/interactions`), and cohort waitlist (`/waitlist`).

## Environment Variables

Configure these environment variables in Render / hosting secrets (or copy `.env.example` to `.env` for local runs):

- `GROQ_API_KEY` — Primary server-side Groq API key (never exposed to browser code)
- `GROQ_MODEL` — Optional reasoning model override (defaults to `openai/gpt-oss-120b`)
- `GROQ_FAST_MODEL` — Optional fast model override (defaults to `openai/gpt-oss-20b`)
- `APP_URL` — Public application URL

Firebase client configuration is stored in `firebase-applet-config.json`.

## Scripts

```bash
npm run dev         # Start Express + Vite dev server on port 3000
npm run build       # Build production frontend bundle to dist/
npm run start       # Run production Express server
npm run lint        # Run TypeScript compiler type check (tsc --noEmit)
npm run test        # Run unit, API security, and safety test suite
npm run test:rules  # Lint firestore.rules with @firebase/eslint-plugin-security-rules
npm run bench       # Run matching & API latency benchmarks
```

## Project Documentation

- [Evaluation Report (Testing, Performance, Security, Safety & User Evaluation)](./docs/EVALUATION.md)
- [Firestore Security Specification](./security_spec.md)
- [Firebase Data Blueprint](./firebase-blueprint.json)
