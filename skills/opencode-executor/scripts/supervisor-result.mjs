import { assistantText } from './assistant-text.mjs';
import { assert, object } from './routing-schema.mjs';

export function supervisorResultText(stage, text) {
  try {
    const result = JSON.parse(text);
    object(result, ['status', 'summary']);
    const allowed = { dispatch: ['READY'], review: ['ACCEPT', 'REPAIR'], recheck: ['ACCEPT'] };
    assert(result.status === 'BLOCKED' || allowed[stage].includes(result.status));
    assert(typeof result.summary === 'string' && result.summary.trim() && result.summary.length <= 2000 && !result.summary.includes('\0'));
    return result;
  } catch {
    return null;
  }
}

export function supervisorResult(stage, events) {
  return supervisorResultText(stage, assistantText(events, { rejectErrors: true }));
}
