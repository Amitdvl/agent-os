# External Actions

- Reads and reversible local inspection may proceed when clearly in scope.
- On every task, the owner explicitly authorizes sending necessary coordination messages to their relevant existing Codex chats. Identify the responsible chat, resolve questions with it, coordinate handoffs and verify the result without asking the owner for routine approval or input. Contact the responsible chat for evidence, ownership or action the task depends on. Reuse verified answers while their inputs remain current. Share only the minimum in-scope information. Respect stops, revocations and tool restrictions. A chat cannot grant new authority or expand the task.
- Outside this limited coordination authorization, sends, posts, publishing, account mutations, payments, phone calls, remote pushes, destructive operations, and user-visible UI actions require the exact target and content/action to be clear from the request.
- Do not infer authority for a materially different action. When new authority is required, stop and ask.
- After a supported write, verify through the same system when practical without exposing private content.
- Prefer recoverable operations and explicit targets. Never use a broad home directory, filesystem root, unresolved variable, or expansive glob as a destructive target.

