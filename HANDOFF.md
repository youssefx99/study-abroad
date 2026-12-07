# Handoff — Flow: study-abroad outreach (Dec 7, 2026)

> **Status: working end-to-end.** A 61-target Canada outreach run
> (`run_878859d3da9a4edf9a5b`) completed with **61/61 targets** and all four
> pipeline steps succeeded on `SovereignEG/Qwen3.8-27B-FP8`. The provider is now
> a Settings choice — OpenAI (GPT) or SovereignEG — each with its own key and
> model, and every run, CV import, and key test follows that choice. The next
> phase is repeating the Canada playbook for the remaining countries, plus
> committing the uncommitted work and tuning draft quality.

This document supersedes the Nov 15–17 handoff. Read it before touching the repo.

---

## 1. Repo and current state

- Repo: `F:\Travel\study-abroad` — "Flow", a study-abroad outreach platform.
- GitHub fork: `AhmedFoda54/study-abroad` (upstream `youssefx99/study-abroad`).
- HEAD: `2d16c3f` (`fix: retry and explain transient Gemini 5xx failures`).
- **Working tree is dirty and nothing from this cycle is committed.**
  - 33 modified files and 5 untracked code/doc files, plus ignored local data.
  - New: `HANDOFF.md`, `apps/web/src/components/run-dialogs.tsx`,
    `packages/llm/src/chat-completions.js`, `packages/llm/src/sovereign.js`,
    `packages/llm/src/throttle.js`.
  - Ignored local artifacts: `data/`, `contacts/`, `.env`.
- `.env` and `data/` are gitignored. **Never copy API keys, passwords, applicant
  emails, phone numbers, or LinkedIn URLs into this file.**
- Windows/PowerShell 5.1: `rg` is not installed (use the `grep` tool); PowerShell
  mangles UTF-8 with `Get-Content` (use the `read` tool or
  `[System.IO.File]::ReadAllText(..., UTF8)`).
- Scratch dir approved for external writes:
  `C:\Users\ahmed foda\AppData\Local\Temp\opencode\`.

### Commands

| Command | State |
|---|---|
| `npm run dev` | Works. 8 services on :4000–4007 + web on :3000. |
| `npm run typecheck` | Passes (web only; backend is JSDoc JS). |
| `npm run build` | Passes. |
| `npm run seed` / `reset` | Works; `FLOW_DATA_DIR` bug is fixed in committed code. |
| `npm run lint` | **Broken** — Next 16 removed `next lint`; no ESLint dep. Use typecheck + build as gates. |

There are still **no tests and no CI**.

---

## 2. Runtime configuration (redacted)

Active local setup in `.env`:

- Provider saved in `data/settings.json`: `sovereign` (seeded from
  `FLOW_LLM_ENGINE` on first start), model `SovereignEG/Qwen3.8-27B-FP8`.
- `FLOW_LLM_ENGINE=sovereign` remains only as a migration fallback; a saved
  provider wins over it.
- `FLOW_SOVEREIGN_MODEL=SovereignEG/Qwen3.8-27B-FP8`
- `SOVEREIGN_API_KEY` present (never print it)
- `TAVILY_API_KEY` present
- `data/secrets.json` holds `openaiApiKey` and `sovereignApiKey`. The OpenAI key
  there is currently rejected by OpenAI; replace it in Settings → API key or
  clear it. Environment keys win over stored keys.
- Gemini remains documented in `.env.example` as a fallback; its env block is
  commented out locally.

SovereignEG Student plan limits and behaviour:

- Free daily allowance, about **3.8M tokens/day**, resets **00:00 Cairo time**.
- **20 requests/minute, 2 concurrent**.
- Flow paces requests at **6,000 ms** (`FLOW_LLM_MIN_INTERVAL_MS` overrides).
- Chat Completions only (no Responses API); the default model supports
  `response_format.json_schema`. Reasoning effort is `none`.
- A 402 means the daily allowance is spent; a 429 is a short burst and is
  retried. The adapter honours `Retry-After` and Gemini-style `retryDelay`.

Local data:

- Primary applicant profile: `app_cff30c0babaf4784b4e4`, **100% complete**;
  CV text imported and stored in `profile.documents` (~8.5k characters).
- Sample profile: `app_b3d32c124d0b4cbfa428`, 100% complete.
- `contacts/Canada.json`: 65 Canadian faculty rows, shape
  `{ name, university, website, google_scholar, others }`. Gitignored.
- `data/prompts.json` holds the live prompt versions (v5 draft / v8 review).
  `packages/shared/src/builtins.js` holds the seeded defaults.

---

## 3. What works now (the production path)

1. **Applicants → profile.** CV text has no tab of its own; it is added through
   **From CV** (upload PDF/DOCX/TXT/MD or paste) on the applicant page. The
   “CV text” checklist row now has an **Import** link that opens the same dialog.
   The check passes when `profile.documents` has >200 characters of text.
2. **Targets → Import.** JSON or CSV/TSV with
   `name,university,website,google_scholar,others`. Preview first, duplicates
   skipped per row. `contacts/Canada.json` is a working example.
3. **Runs → New run.** Choose the profile, the **Faculty outreach** pipeline,
   and targets. Use **concurrency 1** for SovereignEG reliability.
4. **Research step.** On dev engines Flow fetches up to 3 of the target's own
   links through Tavily `/extract`, then runs a Tavily search for recent work,
   and injects both as first-hand evidence. This fixed the earlier “links the
   user checked were reported unavailable” problem.
5. **Analysis step.** Produces `fit_score` (0–100), `fit_verdict`
   (`strong | promising | weak | mismatch`), `why_match`, `talking_points`,
   `concerns`, `profile_gaps`, `suggested_angle`.
6. **Outreach steps.** `draft` writes the message; `final` reviews and tightens.
   The Faculty pipeline's `final` step is non-optional, so a failed review marks
   the target failed instead of silently passing.
7. **Run detail.** Opens on **2 Assess the fit** (not Research), including when
   switching targets. The target list has a **fit-score filter** (`≥ > ≤ <`,
   0–100), colour-coded score chips, a “N of M” header, and a Clear action.
8. **Outreach emails.** Closing paragraph is prompt-driven, not hardcoded. As of
   Dec 5 the prompts require a **CV-only** offer and forbid transcripts,
   certificates, portfolios, other documents, and “attached” claims.

### Canada proof run

| Fact | Value |
|---|---|
| Run | `run_878859d3da9a4edf9a5b` |
| Label | Faculty outreach · 61 targets |
| Result | **61/61 succeeded**; research, analysis, draft, final all succeeded |
| Options | concurrency 1, English, professional, 260 words, live (not demo) |
| Wall clock | ~29 minutes (01:06 → 01:35 UTC on Dec 1) |
| Tokens | ~1.66M total across 244 calls |
| Model | `SovereignEG/Qwen3.8-27B-FP8 (sovereign)` |
| Fit scores | min 15, median 45, max 72; 9 targets ≥60 |
| Verdicts | 9 promising, 40 weak, 12 mismatch, 0 strong |

Capacity rule of thumb: **~30 minutes and ~1.7M tokens per 60 targets** on
concurrency 1. That fits comfortably inside one daily allowance.

**Quality caveat:** the pipeline is reliable, but the scores show the applicant
profile and the target set are only partly aligned. That is a content/tuning
problem, not a runtime failure. Use the fit filter (`≥60`) to prioritise.

**Important for reusing Canada:** that run was generated **before** the CV-only
prompt change, so **24 of its 61 final bodies still mention a transcript** (one
says “attached”). Regenerate or edit those before sending. New runs will not
have this problem; a live test on Dec 5 produced:

> “Could you tell me if you are accepting new Master's students for the 2027
> intake? I am happy to send my CV for your review.”

with zero transcript mentions.

---

## 4. Changes made this cycle

### 4.1 SovereignEG engine (replaces Gemini as the daily driver)

- `packages/llm/src/chat-completions.js` — one shared OpenAI-compatible Chat
  Completions adapter: provider registry, model/base-URL overrides, usage
  normalisation, error translation, `Retry-After`/`retryDelay` handling,
  bounded retries, JSON-Schema `response_format`, and optional prompt-only
  schema fallback.
- `packages/llm/src/sovereign.js` — SovereignEG provider entry and
  `runSovereignPrompt`.
- `packages/llm/src/throttle.js` — process-wide request spacing; defaults
  Gemini 12,000 ms and SovereignEG 6,000 ms; abort-aware sleeps.
- `packages/llm/src/gemini.js` — refactored onto the shared adapter (was ~200
  lines of duplicated wire code).
- `packages/llm/src/index.js` — `isSovereignEngine`, `activeChatEngine`,
  `describeEngineModel`, routing, and `sovereign` engine return value.
- `services/orchestrator/src/runner.js` — paces step dispatch across all stage
  services and emits `run.pacing` events; `index.js` and `executor.js` include
  SovereignEG in demo-mode detection.
- `.env.example` — documented the third engine, its limits, pacing, and key.

Live verification: `GET /v1/models` returned 200 and listed the model;
structured output and real calls worked.

### 4.2 Research grounded in the target's real pages

- `packages/search/src/index.js` — added `extractPages()` (Tavily `/extract`,
  up to 3 pages, 6k chars/page, skips thin pages) and `renderPageEvidence()`.
- `packages/llm/src/executor.js` — on OpenCode/Gemini/Sovereign, extracts the
  target's own links first, then runs a search for recent work, and injects both.
  Also fixed a silently-swallowed extraction bug caused by an undefined `signal`
  reference (caught by a live service test, not by typecheck).
- Verified live: the research service returned `verified: true`, page evidence
  true, search results true, and 3 recent works for a real professor.

### 4.3 Prompt and pipeline correctness

- **`outreach.review` v4** — output field `message` → `body`; removed non-schema
  `claims_used` output instruction; added `remaining_risks`. Published as a new
  version, not mutated in place.
- **Faculty outreach final step** — `optional: false` in `data/pipelines.json`
  and `packages/shared/src/builtins.js`, so a failed review marks the target
  failed instead of silently succeeding.
- **CV-only document rule** — published `outreach.first_contact` **v5** and
  `outreach.review` **v8**; mirrored in `builtins.js`; demo output changed to
  “send my CV”. Live-tested on Qwen: draft and review both produce a CV-only
  offer with no transcript and no attachment claim.
- There is still an unused **“Draft the first message (copy)”** prompt (v1) with
  the old “send documents” wording. No pipeline uses it; ignore or delete it.

### 4.4 UI

- `apps/web/src/app/prompts/[key]/page.tsx` — copy button on both the
  instructions and task fields; copies current editor text including unsaved
  edits.
- `apps/web/src/app/runs/[id]/page.tsx` — analysis-tab default, fit-score
  filter/operator/threshold, score chips, selection sync when the filter hides
  the open target, and empty states.
- `apps/web/src/app/applicants/[id]/page.tsx` — **Import** action on the CV-text
  checklist row. Verified in-browser; opens “Start from your CV”.
- **Run rename and delete** — `apps/web/src/components/run-dialogs.tsx` holds
  `RenameRunDialog` and `DeleteRunDialog`, used from the run history and the run
  detail header. `PATCH /runs/:id` accepts only `label` (1–200 chars) via
  `runPatchSchema`; results stay immutable. `DELETE /runs/:id` still refuses a
  live run, and the dialog explains that instead of failing silently. Cloud mode
  (`apps/web/src/lib/cloud/local-api.ts`) mirrors both routes.
- **Target delete** — each target row now has a direct trash action with a
  confirmation dialog, alongside the existing bulk delete and the delete button
  inside the edit dialog. Already-used targets leave their past run results
  untouched.
- **Prompt-block deduplication** — once a profile has structured education,
  experience, publications, or skills, `profileToPromptBlock` no longer appends
  the raw CV document text; it adds the education notes, email, and phone
  instead. CV import now also captures education notes and a `customFields`
  array (projects, awards, leadership), so the parts that had no dedicated tab
  survive the change. The Preview tab explains why the CV is not repeated.

### 4.5 Provider switch: OpenAI (GPT) or SovereignEG

- **Settings → API key** opens with two provider cards. Selecting one saves the
  choice immediately, so the key panel, header badge, and every later call agree
  about the provider. Each provider keeps its own model and its own key;
  switching does not discard the other credential.
- `packages/shared/src/constants.js` — `LLM_PROVIDERS`, `PROVIDER_DEFAULTS`,
  `DEFAULT_SOVEREIGN_MODEL`, and a $0 SovereignEG price entry.
- `packages/shared/src/schemas/settings.js` — `provider`, `openaiModel`, and
  `sovereignModel`; `apiKeyInputSchema` carries the provider.
- `packages/llm/src/secrets.js` — resolves the selected provider, model, key, and
  base URL from `data/settings.json` + `data/secrets.json`. Precedence:
  dev-only `opencode`/`gemini` env > saved provider > env `sovereign` migration
  fallback > OpenAI.
- `packages/llm/src/executor.js`, `index.js`, and `chat-completions.js` — the
  selected provider/model/key flow into the call; a provider with no key forces
  demo mode rather than failing forty targets in.
- `services/orchestrator/src/index.js` — provider-aware settings payload, dual
  key GET/PUT/DELETE/test, overview, and demo-mode detection.
- `apps/web/src/app/api/execute/route.ts` — the hosted route accepts `provider`
  and `model`; OpenAI uses the Responses API, SovereignEG uses Chat Completions.
- Cloud mode mirrors the switch in `apps/web/src/lib/cloud/api-key.ts` and
  `local-api.ts`; `run-engine.ts` and `cv-import.ts` send the active provider and
  model with every hosted call.
- **Verified live on Dec 7:** switching to OpenAI reported its stored key
  rejected; switching back to SovereignEG tested OK
  (`SovereignEG/Qwen3.8-27B-FP8`, 21 tokens); a self-hosted `/api/run-step`
  smoke call returned `ready` with
  `usage.model = "SovereignEG/Qwen3.8-27B-FP8 (sovereign)"`.
- **Browser check:** both provider cards render, switching shows the matching key
  panel and model picker, and SovereignEG's environment key is correctly locked
  (not editable from the UI). The only console 404 is `/favicon.ico`.

---

## 5. Trials log: what failed, what worked

| Trial | Outcome | Cause / evidence | Resolution |
|---|---|---|---|
| OpenAI as the live engine | Blocked | No paid key; runs silently fell into demo mode. | Kept as optional live path; not used for this project. |
| Gemini free tier, run `run_7a25cf4c70e14842a3fd` | **Failed** | Research step: `429` free-tier quota used up. Analysis/draft skipped. | Pacing added; ultimately replaced Gemini with SovereignEG. |
| Gemini free tier, run `run_632facac8c26434c8c1f` | **Failed** | Research and analysis succeeded; draft failed with `503` under load after retries. | Same: abandoned Gemini for this workload. |
| OpenCode local engine | Viable, not used | Needs a running local OpenCode client and has free-usage caps. | Still available as `FLOW_LLM_ENGINE=opencode`; SovereignEG is the daily driver. |
| SovereignEG smoke test | **Succeeded** | `/v1/models` 200, model listed, JSON-Schema response valid, real calls returned. | Became the active engine. |
| Research v1 (search only) | Flawed | Searched the name but did not open the target's own links; page evidence missing, so research sometimes reported checked links as unavailable. | Added Tavily `/extract`; both pages and search now injected. |
| Link extraction v1 | **Silently failed** | An undefined `signal` reference skipped extraction; typecheck could not catch it. | Removed the bad reference; verified through the live research service. |
| `outreach.review` v3 | Broken output contract | Asked for `message`; run page expects `body`. Also asked for non-schema `claims_used`. | v4 fixed field names and schema alignment. |
| Faculty `final` optional | Masked failures | A failed review still marked the target as passing. | Set `optional: false`. |
| Analysis tab default | Wrong first screen | Run/target click opened Research; fit score was hidden. | Default now prefers the started/finished analysis step. |
| 64-target run `run_7e8bae5a02914dae8e5e` | **Cancelled by choice** | Not a crash: manually cancelled at 29 drafts / 30 analyses to stop the run. Concurrency 2. | Superseded by the 61-target concurrency-1 run. |
| Jim Little early run | Misleading result | Score 10/mismatch predates the research-evidence fix. | Re-run the target to get corrected analysis; old runs keep old output. |
| Canada 61-target run | **Succeeded** | 61/61 targets, 4/4 steps each, 29 minutes, 1.66M tokens. | This is the reference run for scale-out. |
| CV-only prompt change | **Succeeded** | Live Qwen draft/review both ended with “I am happy to send my CV for your review”; no transcript, no “attached”. | Active for all new runs. |

---

## 6. Open work and next steps

### Immediate

1. **Commit the uncommitted work.** 33 modified + 5 untracked files. Suggested
   split:
   - `feat: add SovereignEG dev engine and request pacing`
   - `feat: switch between OpenAI and SovereignEG in Settings`
   - `fix: ground research in the target's own pages`
   - `feat: open runs on analysis and filter targets by fit score`
   - `feat: copy prompt fields and link the CV import`
   - `fix: require a CV-only offer in outreach emails`
2. **Replace or clear the rejected OpenAI key.** The key currently stored in
   `data/secrets.json` is rejected by OpenAI. Settings → API key → OpenAI card
   accepts a new one; leaving it in place only affects the OpenAI provider.
3. **Regenerate or edit the 24 Canada drafts that mention transcripts** before
   sending. The prompt fix only affects new generations.

### Country scale-out playbook (repeat for each country)

This is the exact sequence that produced the Canada run. It is known-good.

1. **Build the contact file** at `contacts/<Country>.json`, an array of
   `{ name, university, website, google_scholar, others }` — same shape as
   `contacts/Canada.json`. One row per professor or programme. Leave a field
   empty rather than guessing it.
2. **Import** it: **Targets → Import → JSON**, paste the file, **Preview**, then
   **Import**. Rows with errors are reported individually; duplicates are skipped
   per row, so one bad row never loses the rest.
3. **Start the run**: **Runs → New run** → applicant
   `app_cff30c0babaf4784b4e4` → pipeline **Faculty outreach** → select the
   imported targets → language `en`, tone `professional`, ~260 words →
   **concurrency 1**. Do not use concurrency 2 on the Student plan.
4. **Wait.** Budget ~30 minutes and ~1.7M tokens per 60 targets. The daily
   allowance is ~3.8M tokens and resets at 00:00 Cairo, so one country per day is
   safe; two large countries in one day may hit the cap.
5. **Triage**: open the run, filter fit score **≥60**, click a target (it opens on
   **2 Assess the fit**), then read the `final` step. Sort out the weak/mismatch
   targets before drafting anything further.
6. **Send manually** for now: copy the `final` body, attach **only the CV**, and
   log the reply. There is no auto-send yet (Issue #3).

New runs use the CV-only prompts (v5 draft / v8 review), so the transcript
problem that affects the old Canada run will not recur.

### Still open (tracked from earlier sessions)

| Issue | Status |
|---|---|
| #1 Relative `FLOW_DATA_DIR` split the JSON store | **Fixed** in committed code; `scripts/seed.js` loads dotenv; store anchors to repo root. |
| #2 Use OpenCode free models instead of OpenAI | **Superseded** by SovereignEG for daily use. OpenCode remains a fallback. |
| #3 Outlook/Graph sending | **Not started.** Product drafts only; sending is manual. Needs an Azure app registration and OAuth PKCE flow. |
| #4 Mark already-run targets in the run wizard | **Fixed** in code: "Already run" badges, last-run hint, select-all skip, review warning. |
| `npm run lint` | Still broken (Next 16). |
| No tests/CI | Still true. |

### Quality work worth doing

- The Canada run's fit scores are weak (median 45, max 72, no “strong”). That is
  mostly profile-to-target alignment, not a pipeline bug. Tighten
  `researchInterests`, the research statement, and the target list; re-run a
  sample and compare.
- Old runs are immutable history. Re-run targets rather than editing stored
  analysis; the run page reads `fit_score` from the succeeded analysis step.
- The unused prompt copy retains old wording. Delete it or update it if it ever
  enters a pipeline.

---

## 7. Suggested skills for the next agent

Call the Skill tool for these when the matching task comes up:

- **`browser-automation`** — after any UI change. Verify the run detail tab,
  fit-score filter, CV import dialog, and prompt copy buttons in a real browser;
  check console errors and failed requests before claiming done.
- **`clean-code-guard`** — before committing the 13-file uncommitted diff.
  Review the new engine adapter, pacing, and research extraction for duplicated
  logic and hidden failure paths.
- **`test-guard`** — if adding the first tests. Best targets: `throttle.js`
  pacing/abort, `extractPages()` failure handling, and the fit-score filter
  predicate.
- **`docs-guard`** — if updating the README or prompt documentation. Verify the
  engine, model, pacing, and CV-only behaviour against the code, not memory.

---

## 8. Quick verification recipes

```powershell
# Gates
npm run typecheck
npm run build

# Confirm the latest run shape (no PII printed)
node -e "const fs=require('fs');const r=JSON.parse(fs.readFileSync('data/runs.json','utf8'));const l=Array.isArray(r)?r:Object.values(r);const x=l[l.length-1];console.log(x.id,x.status,x.items.length,'targets');for(const i of x.items)console.log(i.targetName,i.status,i.steps.map(s=>s.key+':'+s.status).join(' '));"

# Confirm active prompt versions
node -e "fetch('http://localhost:4003/prompts/outreach.first_contact').then(r=>r.json()).then(j=>console.log('draft v'+j.data.activeVersion));fetch('http://localhost:4003/prompts/outreach.review').then(r=>r.json()).then(j=>console.log('review v'+j.data.activeVersion));"

# Switch provider and test the active provider's key (self-hosted)
Invoke-RestMethod -Method Patch http://localhost:4000/api/settings `
  -ContentType 'application/json' -Body '{"provider":"sovereign"}'
Invoke-RestMethod -Method Post http://localhost:4000/api/settings/api-key/test

# One live executor call (proves the selected provider answers)
$body = @{ context = @{}; step = @{ key='smoke'; title='Smoke'; userPrompt='Reply with the single word: ready'; outputSchema=$null; config=@{ webSearch=$false } } } | ConvertTo-Json -Depth 6
Invoke-RestMethod -Method Post http://localhost:4000/api/run-step `
  -ContentType 'application/json' -Body $body
```

Browser checks use the installed browser automation script, for example:

```powershell
node "C:\Users\ahmed foda\.claude\skills\browser-automation\browser.mjs" `
  "http://localhost:3000/runs/<runId>" --wait "[role=tab]" `
  --screenshot "C:\Users\ahmed foda\AppData\Local\Temp\opencode\run.png"
```

Expected: run detail opens on **2 Assess the fit**; fit filter `≥60` narrows the
list and keeps the selected target visible; prompt editor copies the current
text; CV checklist **Import** opens the import dialog.

---

## 9. Files most likely to matter next

| Area | Path |
|---|---|
| Engine routing | `packages/llm/src/index.js` |
| Provider/model/key resolution | `packages/llm/src/secrets.js` |
| Chat adapter / provider registry | `packages/llm/src/chat-completions.js` |
| SovereignEG provider | `packages/llm/src/sovereign.js` |
| Provider catalog and defaults | `packages/shared/src/constants.js` |
| Settings schema | `packages/shared/src/schemas/settings.js` |
| Pacing | `packages/llm/src/throttle.js` |
| Research evidence | `packages/llm/src/executor.js`, `packages/search/src/index.js` |
| Run pacing | `services/orchestrator/src/runner.js` |
| Provider settings / demo-mode detection | `services/orchestrator/src/index.js` |
| Provider switch UI | `apps/web/src/app/settings/page.tsx`, `apps/web/src/components/api-key-card.tsx` |
| Cloud settings, keys, run engine | `apps/web/src/lib/cloud/local-api.ts`, `api-key.ts`, `run-engine.ts` |
| Hosted model route | `apps/web/src/app/api/execute/route.ts` |
| Prompt defaults | `packages/shared/src/builtins.js` |
| Live prompt versions | `data/prompts.json` (v5 draft / v8 review) |
| Run detail UI | `apps/web/src/app/runs/[id]/page.tsx` |
| Run rename/delete dialogs | `apps/web/src/components/run-dialogs.tsx` |
| Prompt editor UI | `apps/web/src/app/prompts/[key]/page.tsx` |
| Applicant/CV UI | `apps/web/src/app/applicants/[id]/page.tsx`, `apps/web/src/components/cv-import-dialog.tsx` |
| Canada target list | `contacts/Canada.json` (gitignored) |
| Reference run | `run_878859d3da9a4edf9a5b` in `data/runs.json` |
