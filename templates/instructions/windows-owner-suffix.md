# Local Machine CLIs

- Use `$rea` only when the user explicitly requests REA. Read the linked `rea` skill and `routing.md`, then check `rea --version`, command help, and `rea capabilities --json`. Start with bounded static inspection and task-local Evidence. Do not run `rea setup` or register MCP clients automatically; target execution, attachment, UI actions, and writes require exact task authority.

# Reusing Approval

- Proceed autonomously within the user's existing authorization. Do not ask again for the same action on the same target when the scope, content and consequences are still covered. A pause, routine retry or change of tool alone does not require new approval. Before retrying a write, check whether it already succeeded.
- Honor later changes or revocations. If a decision or fresh approval is required, explain what changed or which requirement applies and ask only for the missing authorization. Keep working on independent authorized steps.

# Windows Prompt Preference

- During an authorized task, handle routine Windows prompts through supported UI tools when the exact target and effect are clear. The owner's preference is to avoid handoffs for routine prompts. This does not authorize granting new network access, changing security or privacy settings, or unrelated account permissions; follow action-time confirmation and tool safety requirements. If a prompt cannot be targeted, report the limitation.

# Failure Investigation

- When a user reports a failure and asks for a fix, investigate the occurrence that already happened using available evidence and supported diagnostics. Pursue and verify authorized fixes or mitigations before handing the problem back. Distinguish observed facts, likely causes, and unknowns; do not promise prevention without evidence. If a genuine blocker remains, report the evidence, actions taken, and precise next step; do not wait for recurrence when existing evidence is sufficient to act.

# Robot Code Delivery: frc1577/2025RobotCode

- For implementation work in `frc1577/2025RobotCode`, complete the requested robot behavior end-to-end and verify it with the applicable project checks and simulation before declaring readiness. Publish the pull request, independently review the complete diff against the requested behavior and project instructions, fix any findings, and rerun the affected checks after every fix. Request final review from Lidor only after the verified implementation and pull request are ready, with current verification evidence and any remaining limitations recorded. Honor explicit local-only, no-push, or no-contact instructions; report genuine blockers and do not claim readiness while required work remains. This repository-scoped instruction does not authorize robot deployment or unrelated external actions.
- Use MapleSim by default for robot simulation verification. Run `robotSimTest -ProbotSim.drivetrain=maple` where supported. Use MapleSim ground truth for physical motion and the pose estimate for control. Verify the engine from each full robot log, for example `Sim/GroundTruth/Pose`. Keep required CTRE tests and label comparison runs separately. A green build or CTRE run alone cannot establish MapleSim coverage. If the target revision lacks MapleSim, verify the same changes in an isolated integration worktree when possible. Report both revisions and any coverage gap.
- Make robot code, tests and simulation tools understandable to a teammate reading them without the author. Start every new or modified function, method and constructor with a brief comment explaining what it does and how it works. Update an existing explanation instead of duplicating it.
- Replace magic numbers with meaningful named constants, group related constants by purpose and include units where relevant. Explain non-obvious decisions inline, especially timing margins, coordinate frames and tie-breakers. Avoid narrating obvious steps.
- Treat readability as a required review check alongside correctness and tests. Before requesting review, trace the algorithm from the code, fix unclear names and verify that comments explain the current behavior. Keep edits scoped to the work.
