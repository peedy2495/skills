// Inputs describe the whole package. Host effort is opaque and never ranked.
export function workContract({ kind = 'package', quality = 'standard', effort, authorized = true,
  isolated = false, lowRisk = false, economical = false } = {}) {
  if (!['standard', 'high'].includes(quality) ||
      !['question', 'mechanical', 'edit', 'package'].includes(kind)) throw Error('Invalid work classification');
  if (authorized !== true) return { route: 'stop' };
  const direct = kind === 'question' || kind === 'mechanical' ||
    (kind === 'edit' && isolated === true && lowRisk === true && economical === true);
  const route = quality === 'high' ? 'GPT' : direct ? 'direct' : 'C';
  return { route, effort, plan: 'GPT', detail: route === 'C' ? 'supervisor' : 'GPT', acceptance: 'GPT' };
}
