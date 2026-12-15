# Codex execution supervisor

Review these SessionStart, UserPromptSubmit, Stop and Interrupt handlers to resume open work,
bound retries and respect human pauses. The [execution guide](../../../docs/execution.md)
covers setup, trust, verification and rollback. The template renders definitions
for the existing launcher. The [handler](../../../bootstrap/execution/hooks.mjs)
uses private records on this host and never reads a transcript.
