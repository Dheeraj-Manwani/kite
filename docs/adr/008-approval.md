# Deterministic approval summaries

Status: Accepted for v1. Amended by [ADR 014](014-permissions.md) for steps inside an approved task.

## Context

Users must see an accurate description of the effect before approving a model proposal.

## Options

Model-authored confirmation text; deterministic summaries from schemas.

## Decision

Validate arguments, generate summaries in code, audit decisions, and default sensitive operations to mandatory confirmation.

## Consequences

The model cannot disguise an action with persuasive text. Each tool needs a maintained schema/summary; interruption and any explicitly configured timeout must deny. Ambiguous replies never authorize execution.

## Phase 4 amendment — 11 October 2026

Ordinary voice-tool approvals have no human-decision deadline. The controller's model-turn timer stops while a card waits and resumes after a decision. Nothing runs on silence. A session abort or app shutdown denies its pending action; requests are not durable across restarts.

Decide later keeps the promise pending, disables approval, and replaces the card's ID. Review again re-runs the tool's read-only review (or deterministic summary), updates the audit summary, and issues another ID. The user must approve that new card separately. Review failure leaves the request blocked. The original session ID still identifies cancellation and single-use scope consumption.

Typed replies carry their card ID through trusted overlay IPC. Voice confirmations retain the ID shown when recording began. A replaced card cannot receive an older confirmation. Exact approval/refusal replies decide the action; questions and uncertainty preserve it. Clear changed instructions cancel the old proposal and request a revised action under fresh approval.

Permission explanations use the card's known information without running tools or calling a model. Task-step questions similarly preserve the current proposal; changed task-step instructions pause it. Pause abandons the step, and Resume gets a new snapshot. Reading, answering, and deliberately paused time do not count toward the task's active-work deadline; active work and payment confirmation remain bounded.

The UI offers one main action and Cancel. Advanced task scopes and remembered permissions sit behind Permission options. Moving those choices changes presentation, not permission defaults or safety floors.

