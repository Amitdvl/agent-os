// Published Standard credit equivalents, never an included-plan debit.
export const rateDate = '2026-12-12';
export const source = 'https://learn.chatgpt.com/docs/pricing';
const rates = new Map([
  ['gpt-6.3-astra', [200,10,1000]], ['gpt-6.2-astra', [200,10,1000]],
  ['gpt-6-astra', [250,25,1250]], ['gpt-6.2-sol', [50,2.5,250]],
  ['gpt-6.1-sol', [50,2.5,250]], ['gpt-6.1-terra', [25,1.25,125]],
  ['gpt-6-sol', [50,5,250]], ['gpt-6-luna', [2.5,.25,12.5]],
]);
export const supported = model => rates.has(model);
export function standardParts(model, {uncachedInput, cachedInput, output}) {
  if (!supported(model)) throw new Error('unknown model rate');
  const tokens = [uncachedInput, cachedInput, output];
  if (!tokens.every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('invalid token count');
  return rates.get(model).map((r, i) => tokens[i] * r / 1e6);
}
export const standardCredits = (model, usage) => standardParts(model, usage).reduce((a,b) => a+b, 0);
