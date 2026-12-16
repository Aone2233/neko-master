import { describe, expect, it } from 'vitest';
import { GatewayControlService } from './gateway-control.service.js';

describe('GatewayControlService', () => {
  it('delivers queued commands to a poller and resolves the result', async () => {
    const service = new GatewayControlService();
    const pending = service.enqueue(7, 'select', { group: 'GLOBAL', name: 'node' }, 1000);
    const command = await service.poll(7, 50);
    expect(command).toMatchObject({ action: 'select', params: { group: 'GLOBAL', name: 'node' } });

    const resolved = service.complete(7, command!.id, { ok: true, data: { success: true }, status: 200 });
    expect(resolved).toBe(true);
    await expect(pending).resolves.toMatchObject({ ok: true, status: 200 });
  });

  it('hands a command to an already waiting poller immediately', async () => {
    const service = new GatewayControlService();
    const polling = service.poll(8, 500);
    const pending = service.enqueue(8, 'mode', { mode: 'rule' }, 1000);
    const command = await polling;
    expect(command).not.toBeNull();
    expect(command?.action).toBe('mode');

    service.complete(8, command!.id, { ok: true, data: { success: true }, status: 200 });
    await expect(pending).resolves.toMatchObject({ ok: true });
  });

  it('returns null when no command arrives before poll timeout', async () => {
    const service = new GatewayControlService();
    const command = await service.poll(9, 20);
    expect(command).toBeNull();
  });

  it('rejects when an agent never reports a result', async () => {
    const service = new GatewayControlService();
    const pending = service.enqueue(10, 'proxies', {}, 30);
    const command = await service.poll(10, 10);
    expect(command).not.toBeNull();
    await expect(pending).rejects.toThrow(/timed out/i);
  });

  it('ignores completion for unknown commands', () => {
    const service = new GatewayControlService();
    expect(service.complete(11, 'missing', { ok: true })).toBe(false);
  });
});
