import { assistantText } from './assistant-text.mjs';
import { assert, object } from './routing-schema.mjs';

export function supervisorResult(stage, events) {
  try {
    const result = JSON.parse(assistantText(events, { rejectErrors: true }));
    object(result, ['status', 'summary']);
    const allowed = { dispatch: ['READY'], review: ['ACCEPT', 'REPAIR'], recheck: ['ACCEPT'] };
    assert(result.status === 'BLOCKED' || allowed[stage].includes(result.status));
    assert(typeof result.summary === 'string' && result.summary.trim() && result.summary.length <= 2000 && !result.summary.includes('\0'));
    return result;
  } catch {
    return null;
  }
}
