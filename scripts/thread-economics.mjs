import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { rateDate, standardCredits } from './codex-pricing.mjs';

// An explicit sensitivity analysis. No timer, model change, or thread mutation.
export function estimate(plan) {
  const { model, remainingCalls, carry, fresh, independent, verifiedHandoff } = plan;
  if (!Number.isSafeInteger(remainingCalls) || remainingCalls < 1 ||
      typeof independent !== 'boolean' || typeof verifiedHandoff !== 'boolean')
    throw new Error('expected remainingCalls and explicit independence and handoff checks');
  // Rates are multiples of 0.25 per million. Compare in integer quarter-microcredits.
  const scale = 4000000;
  const cost = u => {
    const units = standardCredits(model,u) * scale;
    if (units > 2 ** 48) throw new Error('estimate out of range');
    return BigInt(Math.round(units));
  };
  const resumeSetup = cost(carry.setup);
  const freshSetup = cost(fresh.setup);
  const resumeStep = cost(carry.perCall);
  const freshStep = cost(fresh.perCall);
  if (!resumeStep || !freshStep) throw new Error('expected nonempty per-call estimates');
  const resume = resumeSetup + resumeStep * BigInt(remainingCalls);
  const restart = freshSetup + freshStep * BigInt(remainingCalls);
  const margin = resumeStep - freshStep;
  const premium = freshSetup - resumeSetup;
  const threshold = margin > 0n ? Math.max(1, Number(premium / margin) + 1) : null;
  const screen = !independent ? 'preserve-continuity' : !verifiedHandoff ? 'verify-handoff' :
    restart < resume ? 'test-fresh' : 'test-continuation';
  return { rateDate, screen, resumeTotal:Number(resume)/scale, freshTotal:Number(restart)/scale,
    firstStrictSavingCallWhenFreshStepCheaper:threshold, accountDebit:null };
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length!==3) throw new Error();
    console.log(JSON.stringify(estimate(JSON.parse(await readFile(process.argv[2],'utf8')))));
  } catch {
    console.error('Invalid plan. See docs/codex-efficiency.md for node scripts/thread-economics.mjs PLAN.json');
    process.exitCode=1;
  }
}
