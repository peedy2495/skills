import { readFileSync } from 'node:fs';

// Only final assistant text from this invocation can be used as a result.
export function assistantText(eventsPath, { rejectErrors = false } = {}) {
  let lastText;
  const parts = []; let finalMessage; let finalSession; let ambiguous = false;
  try {
    for (const line of readFileSync(eventsPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (rejectErrors && event.type === 'error') return;
      if (event.part?.messageID) finalMessage = event.part.messageID;
      if (event.sessionID) {
        if (finalSession && finalSession !== event.sessionID) ambiguous = true;
        finalSession = event.sessionID;
      }
      if (event.type === 'text' && event.part?.type === 'text' && typeof event.part.text === 'string') {
        lastText = event.part.text;
        if (event.part.messageID && event.part.id) parts.push(event.part);
      }
    }
  } catch {
    return;
  }
  if (ambiguous) return;
  // V2's native client reconciles completed text parts. Reassemble only the final
  // assistant message, never tool/reasoning text or a previous message's report.
  if (finalMessage && finalSession) {
    const seen = new Map(); const text = [];
    for (const part of parts.filter(p => p.messageID === finalMessage)) {
      if (part.sessionID !== finalSession) return;
      if (seen.has(part.id)) { if (seen.get(part.id) !== part.text) return; continue; }
      seen.set(part.id, part.text); text.push(part.text);
    }
    lastText = text.join('');
  }
  return lastText?.replace(/\r\n/g, '\n').trim();
}
