# Deterministic specialist context projection

The durable checkpoint is the execution record. `compactSpecialistInput` builds a separate, ephemeral model request; it does not modify stored calls, approval state, job receipts, grants or execution counters. Rejoining a task continues the same workflow and never submits completed calls again.

## Completed tool cycles

`projectCompletedToolCycles` recognizes contiguous reasoning, function calls and exactly matching outputs. Each call must be completed and agree with the durable ledger in ID, name, effective arguments and result. Duplicate IDs, missing outputs, incomplete or uncertain calls, and intervening messages prevent that cycle from being archived.

Older verified cycles can become one assistant `commentary` message containing historical data. Adjacent verified cycles may share a message, but never cross a message or unsettled-call boundary. A manifest records provenance, call IDs and item metadata; separately framed payload text retains argument and result strings exactly without serializing them inside another JSON string. A SHA-256 of the ordered payload string array verifies reconstruction, including escaping and Unicode. Embedded text remains untrusted data and grants no authority. No model writes a summary.

Only old opaque `encrypted_content` is omitted from this request projection; its hash and length remain, and its original bytes stay in the checkpoint. Reasoning summaries and other fields remain. The latest two complete cycles retain native Responses structure, pairing and encrypted reasoning, together with any field projections already approved by the earlier deterministic compactor. The conversion is skipped unless it saves space.

## Responses contract and limitation

The installed OpenAI 7.5.0 SDK types `EasyInputMessage` broadly with assistant role, optional `commentary` phase and a string or input-content array. **Type acceptance is not provider acceptance:** the native Azure request on 2026-11-12 rejected assistant `input_text` array content with HTTP 400 `invalid_value` at `input[1].content[0]`. The projection therefore uses the portable scalar `content` string form, with a manifest and exact payload framing. It does not fabricate provider output-message IDs. The [Responses create reference](https://developers.openai.com/api/reference/resources/responses/methods/create) documents the message schema. The subsequent native scalar-string request was accepted and produced the next tool call; this verifies that request shape, not completion of the whole workflow or future input-budget fit.

This is custom transcript projection, not the provider's opaque `/responses/compact` operation. Changing an earlier prefix can cause the provider to disregard preserved reasoning after that change; retaining the tail's reasoning does **not** guarantee its reuse or unchanged model behavior. See [preserved reasoning](https://developers.openai.com/api/docs/guides/preserved-reasoning) and [provider compaction](https://developers.openai.com/api/docs/guides/compaction). A smaller valid request is not evidence of successful live completion; the normal request guard and workflow acceptance checks still apply.

## Regression coverage

`server/tests/multiagent-context-cycles.test.ts` checks raw-checkpoint immutability, exact facts and authorization boundaries, two-cycle pairing, uncertain/mismatched/duplicate calls, parallel-call atomicity, message barriers, reconstruction of escaped Unicode text, and the no-savings case. `multiagent-context.test.ts` and `multiagent-context-scope.test.ts` cover the earlier field-level projections. These tests use synthetic data and do not call a provider.

## Operator corrections at evaluation

`corrections.ts` binds an engine-created `task.resume_instructions` event to the original checkpoint message using the task and workflow IDs, input index, instruction length and SHA-256. It also checks the fixed no-new-permissions scope. Only matching user-message payloads containing 1–4000 characters enter `EvaluationContext.operatorCorrections`; arbitrary tool text, an unpaired message, altered instructions or conflicting events cannot become evaluator instructions.

The original task objective and acceptance criteria stay recorded. The evaluator receives these attested execution clarifications separately from untrusted observations; they do not grant tools, authorize spending, bypass approval or force acceptance. Both ordinary evaluation and the existing explicit reevaluation route use this binding. `multiagent-operator-corrections.test.ts` covers tampering, isolation, bounds, duplicates and immutable history; `multiagent-resume-instructions.test.ts` verifies the real engine passes the correction only to the selected task's evaluator.
