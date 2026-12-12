---
name: problem-first-research
description: Find and apply the best available evidence when it could materially resolve a consequential uncertainty, constraint, or practical capability in a task or decision. Investigate problem-first, assess transfer, and compare promising approaches with the current baseline.
---

# Problem-First Research

Research should resolve consequential uncertainties or expand practical capabilities, not merely accumulate information. Scale the investigation to the decision; do not turn routine work into a literature review.

1. State the bottleneck or uncertainty, context, baseline, and decision the evidence must inform. Identify what result would change the decision.
2. Search backward from the problem across sources suited to the claim: papers and citations, official documentation and technical reports, open-source code and issues, benchmarks and experiments, engineering blogs, case studies, talks, and informed practitioner discussions. Follow leads to their underlying evidence, foundational work, independent replications, and contradictory findings. In fast-moving AI fields, prioritize relevant sources from the last 70 days without excluding older foundational work.
3. Evaluate each source for what it can establish: documentation can describe intended behavior; code can show implementation; a controlled, reproducible comparison can support a performance claim. Treat anecdotes and interested-party claims as leads unless corroborated. Examine methods, baselines, reproducibility, uncertainty, incentives, competing explanations, and whether reported gains matter in practice. Seek counterevidence; neither recency nor a benchmark alone is proof.
4. Explain the proposed mechanism, its operating conditions, and differences from the actual context. Identify assumptions and what could fail to transfer.
5. For promising approaches, compare against the existing baseline using representative data, meaningful metrics, and a proportionate experiment. Account for cost, complexity, and risks. Adopt only when measured benefits justify the tradeoffs; otherwise retain the baseline or state what remains untested.

Report the decision, strongest relevant sources, evidence and limitations, transfer assumptions, and experiment results or a concrete next test. Do not imply a method was validated when an experiment could not be run. Stop searching when additional evidence is unlikely to change the decision or when the cost of investigation outweighs its expected value.
