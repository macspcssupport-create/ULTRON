// One-click confirmations for the few commands the guard flags.
import { randomUUID } from 'node:crypto';
import { assessCommand } from './guard.js';

export class Confirms {
  #pending = new Map(); // id -> { resolve, chatId, tool, command, reasons }

  wait(id, chatId, signal, info = {}) {
    // A reused id must not orphan the earlier waiter, or that turn hangs for good.
    if (this.#pending.has(id)) this.answer(id, false);
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve(false);
        return;
      }
      const entry = {
        resolve,
        chatId,
        tool: String(info.tool || ''),
        command: String(info.command || ''),
        reasons: Array.isArray(info.reasons) ? [...info.reasons] : [],
        signal: signal || null,
        onAbort: null,
      };
      if (signal) {
        entry.onAbort = () => this.answer(id, false);
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.#pending.set(id, entry);
    });
  }

  answer(id, allowed) {
    const p = this.#pending.get(id);
    if (!p) return false;
    this.#pending.delete(id);
    if (p.signal && p.onAbort) p.signal.removeEventListener('abort', p.onAbort);
    p.resolve(Boolean(allowed));
    return true;
  }

  cancelChat(chatId) {
    for (const [id, p] of this.#pending) if (p.chatId === chatId) this.answer(id, false);
  }

  // Waiting confirmations, so a reloaded window can show the OK card again.
  list() {
    return [...this.#pending].map(([id, p]) => ({ id, chatId: p.chatId, tool: p.tool, command: p.command, reasons: [...p.reasons] }));
  }
}

// PreToolUse hook: any tool whose input has a shell `command` (Bash, PowerShell,
// and whatever comes next) is checked; flagged ones wait for sir's click.
// With interactive false (a scheduled run nobody is watching) flagged commands
// are refused straight away, since there is no one to click Allow.
export function makeGuardHook({ isOn, emit, confirms, chatId, interactive = true }) {
  return async (input, _toolUseID, { signal } = {}) => {
    if (input?.hook_event_name !== 'PreToolUse' || !isOn()) return {};
    // Inside Ultron's throwaway sandbox nothing is real, so nothing needs a confirmation.
    if (String(input.tool_name || '').startsWith('mcp__ultron__sandbox_')) return {};
    const command = input.tool_input && typeof input.tool_input.command === 'string' ? input.tool_input.command : null;
    if (!command) return {};
    const verdict = assessCommand(command, { cwd: typeof input.cwd === 'string' ? input.cwd : undefined });
    if (!verdict.flagged) return {};
    if (!interactive) {
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `Blocked: you are running on your own (a scheduled task), so sir can't approve a command that can't be undone (${verdict.reasons.map((r) => r.text).join('; ')}). Don't work around it; say in your report what you wanted to run and why.`,
        },
      };
    }

    const id = randomUUID();
    emit({ type: 'confirm', id, tool: input.tool_name, command, reasons: verdict.reasons });
    const allowed = await confirms.wait(id, chatId, signal, { tool: input.tool_name, command, reasons: verdict.reasons });
    emit({ type: 'confirm_result', id, allowed });
    return {
      hookSpecificOutput: allowed
        ? { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'Sir approved this command.' }
        : {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: 'Sir declined this command. Do not retry it or work around it; ask sir what to do instead.',
          },
    };
  };
}
