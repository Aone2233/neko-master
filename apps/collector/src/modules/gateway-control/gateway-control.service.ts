import { randomUUID } from 'node:crypto';

export type AgentControlAction =
  | 'proxies'
  | 'select'
  | 'delay'
  | 'configs'
  | 'mode'
  | 'connections'
  | 'close-connections';

export interface AgentControlCommand {
  id: string;
  action: AgentControlAction;
  params: Record<string, unknown>;
  createdAt: number;
}

export interface AgentControlResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  status?: number;
}

interface PendingCommand {
  resolve: (result: AgentControlResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface BackendControlQueue {
  commands: AgentControlCommand[];
  waiters: Array<(command: AgentControlCommand | null) => void>;
  pending: Map<string, PendingCommand>;
}

const DEFAULT_POLL_HOLD_MS = 7000;
const DEFAULT_COMMAND_TIMEOUT_MS = 15000;

function positiveIntFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Relays control commands (proxy switching, delay tests, connections, mode) to
 * agent-mode backends. Agents run behind NAT / on LANs unreachable from the
 * panel, so they long-poll this service and post the result back.
 */
export class GatewayControlService {
  private readonly queues = new Map<number, BackendControlQueue>();

  private getQueue(backendId: number): BackendControlQueue {
    let queue = this.queues.get(backendId);
    if (!queue) {
      queue = { commands: [], waiters: [], pending: new Map() };
      this.queues.set(backendId, queue);
    }
    return queue;
  }

  enqueue(
    backendId: number,
    action: AgentControlAction,
    params: Record<string, unknown> = {},
    timeoutMs = positiveIntFromEnv('AGENT_CONTROL_TIMEOUT_MS', DEFAULT_COMMAND_TIMEOUT_MS),
  ): Promise<AgentControlResult> {
    const queue = this.getQueue(backendId);
    const command: AgentControlCommand = {
      id: randomUUID(),
      action,
      params,
      createdAt: Date.now(),
    };

    return new Promise<AgentControlResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        queue.pending.delete(command.id);
        const index = queue.commands.findIndex((item) => item.id === command.id);
        if (index >= 0) queue.commands.splice(index, 1);
        reject(new Error('Agent control command timed out'));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      queue.pending.set(command.id, { resolve, reject, timer });
      const waiter = queue.waiters.shift();
      if (waiter) {
        waiter(command);
      } else {
        // Bound the queue so a dead agent cannot accumulate commands forever.
        if (queue.commands.length >= 32) queue.commands.shift();
        queue.commands.push(command);
      }
    });
  }

  poll(
    backendId: number,
    waitMs = positiveIntFromEnv('AGENT_CONTROL_POLL_HOLD_MS', DEFAULT_POLL_HOLD_MS),
  ): Promise<AgentControlCommand | null> {
    const queue = this.getQueue(backendId);
    const queued = queue.commands.shift();
    if (queued) return Promise.resolve(queued);

    return new Promise<AgentControlCommand | null>((resolve) => {
      let settled = false;
      const finish = (command: AgentControlCommand | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const index = queue.waiters.indexOf(finish);
        if (index >= 0) queue.waiters.splice(index, 1);
        resolve(command);
      };
      const timer = setTimeout(() => finish(null), waitMs);
      if (typeof timer.unref === 'function') timer.unref();
      queue.waiters.push(finish);
    });
  }

  complete(backendId: number, commandId: string, result: AgentControlResult): boolean {
    const queue = this.queues.get(backendId);
    const pending = queue?.pending.get(commandId);
    if (!queue || !pending) return false;
    clearTimeout(pending.timer);
    queue.pending.delete(commandId);
    pending.resolve(result);
    return true;
  }

  pendingCount(backendId: number): number {
    return this.queues.get(backendId)?.pending.size ?? 0;
  }
}

export const gatewayControlService = new GatewayControlService();
