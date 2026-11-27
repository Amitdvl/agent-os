# Local Machine CLIs

- Use `$rea` only when the user explicitly requests REA. Read the linked `rea` skill and `routing.md`, then check `rea --version`, command help, and `rea capabilities --json`. Start with bounded static inspection and task-local Evidence. Do not run `rea setup` or register MCP clients automatically; target execution, attachment, UI actions, and writes require exact task authority.

# Windows Prompt Preference

- During an authorized task, handle routine Windows prompts through supported UI tools when the exact target and effect are clear. The owner's preference is to avoid handoffs for routine prompts. This does not authorize granting new network access, changing security or privacy settings, or unrelated account permissions; follow action-time confirmation and tool safety requirements. If a prompt cannot be targeted, report the limitation.

# Failure Investigation

- When a user reports a failure and asks for a fix, investigate the occurrence that already happened using available evidence and supported diagnostics. Pursue and verify authorized fixes or mitigations before handing the problem back. Distinguish observed facts, likely causes, and unknowns; do not promise prevention without evidence. If a genuine blocker remains, report the evidence, actions taken, and precise next step; do not wait for recurrence when existing evidence is sufficient to act.
