# Local production phase after a diagnostic run

The harness keeps the original diagnostic configuration, submitted plan, workflow and observation folder unchanged. `phase: "production"` is an explicit separate contract, not a successful retry of the earlier failed workflow.

The production configuration requires a local project, its JSON brief and Markdown handoff, an exact upstream workflow ID, the rejected historical job ID, and `maxVideoCredits: 0`. It accepts no generation model or model amendment. Preparation checks the upstream is still failed and its Director completed with an accepted verdict. The rejected job reference is provenance supplied by the reviewed handoff, not a new accepted media deliverable.

The five tasks run in order: **Animador → Programador → Optimizador → Auditor → Publicador**. Animador edits only the approved originals into the editorial forward/reverse transition and records actual local paths, hashes, a reproducible script, a QA report, eight frames and their manifest. The remaining roles implement the site, optimize it, independently inspect desktop and compact-browser behavior, and deliver the verified local preview. Auditor is read-only: it reports checks and screenshot references in its outcome, reviews Optimizador's HTTP Range evidence and never claims its own network probe. Publicador independently verifies HTTP 206/MIME with its execution tools, persists the accepted Auditor outcome as `audit.json` and writes `delivery.json`; it does not edit the application. Generation, additional spending and cloud publication are out of scope.

Prepare without sending a chat:

```powershell
bun --no-env-file scripts/verify-motion-site.ts --config output/motion-site-input-2026-11-12/production-config.json
```

The prepared `production-plan.json` and `production-prompt.txt` contain the exact bounded plan. The orchestrator sends the prompt once through the native interface. Persist the **actual** new AG-UI run ID, existing channel/thread IDs, API origin and a snapshot of the production configuration in `run.json` in a **new** directory under `output/motion-site-verification/`. Save the submitted plan/prompt there as new evidence. Never replace the diagnostic `run.json`, prompt, amendment or terminal report.

Observe that new directory only:

```powershell
bun --no-env-file scripts/verify-motion-site.ts --observe output/motion-site-verification/<new-production-folder>
```

Observation is GET-only. In production mode it selects the unique workflow matching the new `sourceRunId`, even when the diagnostic workflow shares its chat. It requires accepted terminal outcomes and AG-UI chat completion, plus editorial evidence, real desktop/compact audit, forward/reverse traversal, autoplay completion and HTTP Range delivery checks. Multiple matches, wrong provenance or missing evidence fail explicitly; observation never resumes, recreates, cancels or submits anything.

The harness validates accepted outcome records. Its report deliberately keeps `artifactsIndependentlyVerified: false`: independently inspect the actual files, hashes, video frames, HTTP 206/MIME responses and browser behavior before claiming a complete deliverable or sharing the preview.
