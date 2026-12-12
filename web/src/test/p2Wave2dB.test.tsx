import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckinAccountRow } from '../api/checkin';
import { WorkspaceProviders } from '../core/providers';
import { safeStorageGet, safeStorageSet } from '../core/storage';
import { BeansTab } from '../pages/checkin/BeansTab';
import { CheckinPage } from '../pages/checkin/CheckinPage';
import { PartnersTab } from '../pages/checkin/PartnersTab';
import { CouponsPage } from '../pages/coupons/CouponsPage';
import { LingxiChatPage } from '../pages/lingxi-chat/LingxiChatPage';
import { NetAgePage } from '../pages/net-age/NetAgePage';
import { StarDayPage } from '../pages/star-day/StarDayPage';
import { UpdateNotifier } from '../shell/UpdateNotifier';
import { WorkspaceShell } from '../shell/WorkspaceShell';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function installPageMeta(page: Record<string, unknown>, features: unknown[] = []) {
  document.head.innerHTML = '';
  const pageMeta = document.createElement('meta');
  pageMeta.name = 'workspace-page';
  pageMeta.content = JSON.stringify(page);
  document.head.append(pageMeta);

  const nonceMeta = document.createElement('meta');
  nonceMeta.name = 'workspace-csp-nonce';
  nonceMeta.content = 'wave2db-nonce';
  document.head.append(nonceMeta);

  const featuresMeta = document.createElement('meta');
  featuresMeta.name = 'workspace-features';
  featuresMeta.content = JSON.stringify(features);
  document.head.append(featuresMeta);
}

function commonShellResponse(url: string, netAgeCounts: Record<string, number> = {}): Response | null {
  if (url === '/api/features') {
    return jsonResponse({ features: [], default_order: [] });
  }
  if (url === '/api/navigation/issues') {
    return jsonResponse({
      counts: {},
      coupon_reminders: { accounts: {}, total: 0 },
      member_benefit_counts: {},
      net_age_counts: netAgeCounts,
      checked_at: '2026-11-27T09:00:00+08:00',
    });
  }
  if (url === '/api/updates') {
    return jsonResponse({
      current_version: '2.1.0',
      platform: 'source',
      available: false,
      checking: false,
      checked_at: 0,
      next_check_at: 0,
      error: '',
      retry_after: 0,
      release: null,
      recommended: null,
      releases_url: 'https://github.com/ddahang/cmcc_workspace/releases',
    });
  }
  if (url === '/api/network') {
    return jsonResponse({
      settings: { ipv4: true, ipv6: false },
      active: { ipv4: true, ipv6: false },
      listening: { ipv4: ['http://127.0.0.1:5500/'], ipv6: [] },
    });
  }
  return null;
}

const flushMicrotasks = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('P2 Wave 2D Part 2 regressions (R-M10 & R-L02 / U8)', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    document.head.innerHTML = '';
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
    } catch {
      // ignore if overridden
    }
    consoleErrorSpy = vi.spyOn(console, 'error');
  });

  afterEach(() => {
    cleanup();
    const actWarnings = consoleErrorSpy.mock.calls
      .map((args: unknown[]) => args.map(String).join(' '))
      .filter((msg: string) => msg.includes('not wrapped in act'));
    expect(actWarnings).toEqual([]);
    vi.restoreAllMocks();
    document.head.innerHTML = '';
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
    } catch {
      // ignore
    }
  });

  /* ==================== R-M10: PartnersTab ==================== */

  it('R-M10: PartnersTab deactivating mid-startPartnerQr cancels QR session and never starts polling', async () => {
    const startDeferred = createDeferred<Response>();
    const cancelledFlows: string[] = [];
    let pollCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/checkin/partners?')) {
        return jsonResponse({
          services: [
            {
              service: 'baidu-map',
              title: '百度地图',
              state: 'needs_update',
              message: '请扫码更新',
              qr_available: true,
            },
          ],
        });
      }
      if (url === '/api/checkin/partners/qr-start') {
        return startDeferred.promise;
      }
      if (url === '/api/checkin/partners/qr-cancel') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { flow_id?: string };
        if (body.flow_id) cancelledFlows.push(body.flow_id);
        return jsonResponse({ ok: true });
      }
      if (url === '/api/checkin/partners/qr-poll') {
        pollCalls += 1;
        return jsonResponse({ flow_id: 'qr-flow-1', login_id: 'acc-1', state: 'pending', message: '等待扫码' });
      }
      return jsonResponse({});
    });

    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    const account: CheckinAccountRow = {
      id: 'acc-1',
      name: '主号',
      phone_masked: '138****0001',
      logged_in: true,
      status: 'active',
    };

    const { rerender } = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <PartnersTab active={true} account={account} />
      </WorkspaceProviders>,
    );

    const qrBtn = (await screen.findByText('扫码更新')).closest('button')!;
    fireEvent.click(qrBtn);

    // Deactivate tab while startPartnerQr is still in-flight
    rerender(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <PartnersTab active={false} account={account} />
      </WorkspaceProviders>,
    );

    const timeoutsBeforeResolve = setTimeoutSpy.mock.calls.filter((c) => c[1] === 500).length;

    await act(async () => {
      startDeferred.resolve(
        jsonResponse({
          flow_id: 'qr-flow-1',
          service: 'baidu-map',
          image: 'data:image/png;base64,AA==',
          message: '请扫码',
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(cancelledFlows).toEqual(['qr-flow-1']));
    const timeoutsAfterResolve = setTimeoutSpy.mock.calls.filter((c) => c[1] === 500).length;
    expect(timeoutsAfterResolve).toBe(timeoutsBeforeResolve);
    expect(pollCalls).toBe(0);
  });

  /* ==================== R-M10: NetAgePage ==================== */

  it('R-M10: NetAgePage unmounting mid-probe stops remaining availability probes and poll timers', async () => {
    installPageMeta({ routeKey: 'net-age', workspace: 'net-age', feature: 'net-age' });
    const availabilityDeferred = new Map<string, ReturnType<typeof createDeferred<Response>>>();
    const probedIds: string[] = [];
    let surprisePolls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellResponse(url);
      if (shell) return shell;
      if (url === '/api/net-age/accounts') {
        return jsonResponse({
          accounts: [
            { id: 'acc-1', name: '号1', phone_masked: '138****0001', logged_in: true, status: 'active' },
            { id: 'acc-2', name: '号2', phone_masked: '138****0002', logged_in: true, status: 'active' },
            { id: 'acc-3', name: '号3', phone_masked: '138****0003', logged_in: true, status: 'active' },
            { id: 'acc-4', name: '号4', phone_masked: '138****0004', logged_in: true, status: 'active' },
            { id: 'acc-5', name: '号5', phone_masked: '138****0005', logged_in: true, status: 'active' },
          ],
          available_counts: {},
        });
      }
      if (url.startsWith('/api/net-age/availability')) {
        const id = new URL(url, 'http://localhost').searchParams.get('id') || '';
        probedIds.push(id);
        const def = createDeferred<Response>();
        availabilityDeferred.set(id, def);
        return def.promise;
      }
      if (url === '/api/net-age/surprise/auto') {
        surprisePolls += 1;
        return jsonResponse({
          enabled: true,
          active: true,
          accounts: [{ id: 'acc-1', running: true }],
        });
      }
      if (url === '/api/seven-day/status') {
        return jsonResponse({ error: 'disabled' }, 404);
      }
      if (url.startsWith('/api/net-age/status')) {
        return jsonResponse({ age: '5年', level: 'V3', available_count: 1, rows: {} });
      }
      return jsonResponse({});
    });

    const { unmount } = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <NetAgePage />
      </WorkspaceProviders>,
    );

    // Wait until the first 3 concurrent probes (acc-2, acc-3, acc-4) are in flight; acc-5 is queued
    await waitFor(() => expect(probedIds).toHaveLength(3));
    expect(probedIds).not.toContain('acc-5');
    const pollsBeforeUnmount = surprisePolls;

    unmount();

    // Resolve all 3 in-flight probes after unmount
    await act(async () => {
      for (const def of availabilityDeferred.values()) {
        def.resolve(jsonResponse({ count: 2 }));
      }
      await Promise.resolve();
      await Promise.resolve();
    });

    // acc-5 must NEVER be probed after unmount
    expect(probedIds).not.toContain('acc-5');
    expect(probedIds).toHaveLength(3);
    expect(surprisePolls).toBe(pollsBeforeUnmount);
  });

  /* ==================== R-M10: CouponsPage ==================== */

  it('R-M10: CouponsPage unmounting mid-probe stops remaining reminder probes and pending timers', async () => {
    installPageMeta({ routeKey: 'coupons', workspace: 'coupons', feature: 'coupons' });
    const reminderDeferred = new Map<string, ReturnType<typeof createDeferred<Response>>>();
    const reminderIds: string[] = [];
    let pendingCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellResponse(url);
      if (shell) return shell;
      if (url === '/api/coupons/accounts') {
        return jsonResponse({
          accounts: [
            { id: 'c-1', name: '券1', phone_masked: '138****0001', logged_in: true, status: 'active', credential_revision: 1 },
            { id: 'c-2', name: '券2', phone_masked: '138****0002', logged_in: true, status: 'active', credential_revision: 1 },
            { id: 'c-3', name: '券3', phone_masked: '138****0003', logged_in: true, status: 'active', credential_revision: 1 },
            { id: 'c-4', name: '券4', phone_masked: '138****0004', logged_in: true, status: 'active', credential_revision: 1 },
            { id: 'c-5', name: '券5', phone_masked: '138****0005', logged_in: true, status: 'active', credential_revision: 1 },
          ],
          reminders: { accounts: {} },
        });
      }
      if (url.startsWith('/api/coupons/pending')) {
        pendingCalls += 1;
        return jsonResponse({
          pending_orders:
            pendingCalls === 1
              ? [
                  {
                    order_id: 'ord-fast',
                    coupon_id: 'cpn-1',
                    coupon_name: '待支付券',
                    expires_in: 0.25,
                  },
                ]
              : [],
        });
      }
      if (url.startsWith('/api/coupons?')) {
        const loginId = new URL(url, 'http://localhost').searchParams.get('login_id') || '';
        if (loginId === 'c-1') {
          return jsonResponse({
            items: [],
            pending_orders: [
              {
                order_id: 'ord-fast',
                coupon_id: 'cpn-1',
                coupon_name: '待支付券',
                expires_in: 0.25,
              },
            ],
            page: 1,
            total: 0,
            has_more: false,
          });
        }
        reminderIds.push(loginId);
        const def = createDeferred<Response>();
        reminderDeferred.set(loginId, def);
        return def.promise;
      }
      return jsonResponse({});
    });

    const { unmount } = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <CouponsPage />
      </WorkspaceProviders>,
    );

    await waitFor(() => expect(reminderIds).toHaveLength(3));
    expect(reminderIds).not.toContain('c-5');
    await waitFor(() => expect(pendingCalls).toBe(1));

    unmount();

    await act(async () => {
      for (const def of reminderDeferred.values()) {
        def.resolve(jsonResponse({ items: [], pending_orders: [], page: 1, total: 0, has_more: false }));
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    // c-5 must NEVER be probed and pending expiry timer must NOT re-fetch /api/coupons/pending
    expect(reminderIds).not.toContain('c-5');
    expect(reminderIds).toHaveLength(3);
    expect(pendingCalls).toBe(1);
  });

  /* ==================== R-M10: BeansTab ==================== */

  it('R-M10: BeansTab unmounting or deactivating mid-pollExecution never calls fetchCheckinBeans or updates inactive state', async () => {
    let beansCalls = 0;
    let taskPollCount = 0;
    const secondTasksDeferred = createDeferred<Response>();
    const thirdTasksDeferred = createDeferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/checkin/beans/tasks')) {
        taskPollCount += 1;
        if (taskPollCount === 1) {
          return jsonResponse({
            running: ['acc-1'],
            records: { 'acc-1': { checked_at: '2026-11-27T08:00:00+08:00', message: '运行中' } },
          });
        }
        if (taskPollCount === 2) return secondTasksDeferred.promise;
        return thirdTasksDeferred.promise;
      }
      if (url.startsWith('/api/checkin/beans')) {
        beansCalls += 1;
        return jsonResponse({
          balance: 100,
          earned: 20,
          spent: 0,
          tasks: [],
          prizes: [],
          message: '已同步',
        });
      }
      return jsonResponse({});
    });

    const pollCallbacks: Array<() => void> = [];
    const origSetInterval = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation(((cb: TimerHandler, delay?: number) => {
      if (delay === 3000 && typeof cb === 'function') {
        pollCallbacks.push(cb as () => void);
        return 99901 as unknown as number;
      }
      return origSetInterval(cb, delay);
    }) as typeof window.setInterval);

    const account: CheckinAccountRow = {
      id: 'acc-1',
      name: '主号',
      phone_masked: '138****0001',
      logged_in: true,
      status: 'active',
    };

    // Part A: deactivate mid-pollExecution -> must not apply stale runStatus or call fetchCheckinBeans
    const { rerender, unmount } = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <BeansTab active={true} account={account} accounts={[account]} partnerLoginsEnabled={false} />
      </WorkspaceProviders>,
    );

    await waitFor(() => expect(beansCalls).toBe(1));
    await waitFor(() => expect(taskPollCount).toBe(1));
    expect(pollCallbacks.length).toBeGreaterThanOrEqual(1);

    act(() => {
      pollCallbacks[0]!();
    });
    await waitFor(() => expect(taskPollCount).toBe(2));

    rerender(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <BeansTab active={false} account={account} accounts={[account]} partnerLoginsEnabled={false} />
      </WorkspaceProviders>,
    );

    await act(async () => {
      secondTasksDeferred.resolve(
        jsonResponse({
          running: [],
          records: { 'acc-1': { checked_at: '2026-11-27T08:05:00+08:00', message: '不应写入失活状态', balance: 120 } },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(beansCalls).toBe(1);
    expect(screen.queryByText(/不应写入失活状态/)).toBeNull();
    unmount();

    // Part B: unmount mid-pollExecution -> must not call fetchCheckinBeans when checked_at changed
    taskPollCount = 0;
    beansCalls = 0;
    pollCallbacks.length = 0;
    const secondView = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <BeansTab active={true} account={account} accounts={[account]} partnerLoginsEnabled={false} />
      </WorkspaceProviders>,
    );
    await waitFor(() => expect(beansCalls).toBe(1));
    await waitFor(() => expect(taskPollCount).toBe(1));

    act(() => {
      // Force next poll to use thirdTasksDeferred
      taskPollCount = 2;
      pollCallbacks[0]!();
    });
    await waitFor(() => expect(taskPollCount).toBe(3));

    secondView.unmount();

    await act(async () => {
      thirdTasksDeferred.resolve(
        jsonResponse({
          running: [],
          records: { 'acc-1': { checked_at: '2026-11-27T08:10:00+08:00', message: '已完成', balance: 150 } },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(beansCalls).toBe(1);
  });

  /* ==================== R-L02 / U8: storage.ts ==================== */

  it('R-L02 (U8): safeStorageGet/safeStorageSet gracefully handle QuotaExceededError and SecurityError', () => {
    const throwingStorage = {
      getItem: () => {
        throw new DOMException('Access denied', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    } as unknown as Storage;

    expect(safeStorageGet(throwingStorage, 'k')).toBeNull();
    expect(safeStorageSet(throwingStorage, 'k', 'v')).toBe(false);
    expect(safeStorageGet(null, 'k')).toBeNull();
    expect(safeStorageSet(undefined, 'k', 'v')).toBe(false);
  });

  /* ==================== R-L02: WorkspaceShell events & dedup ==================== */

  it('R-L02: WorkspaceShell dispatches net-age-counts-updated and deduplicates visibilitychange+focus within 500ms', async () => {
    installPageMeta({ routeKey: 'home', workspace: 'home', feature: '' });
    let issuesCalls = 0;
    const receivedEvents: Array<Record<string, number>> = [];
    const onNetAgeUpdated = (event: Event) => {
      receivedEvents.push((event as CustomEvent<Record<string, number>>).detail);
    };
    window.addEventListener('net-age-counts-updated', onNetAgeUpdated);

    let nowMs = 10_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/navigation/issues') {
        issuesCalls += 1;
        return jsonResponse({
          counts: {},
          coupon_reminders: { accounts: {}, total: 0 },
          member_benefit_counts: {},
          net_age_counts: { 'acc-1': 3 },
          checked_at: '2026-11-27T09:00:00+08:00',
        });
      }
      const shell = commonShellResponse(url);
      if (shell) return shell;
      return jsonResponse({});
    });

    try {
      render(
        <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
          <WorkspaceShell title="测试页">
            <div>SHELL_BODY</div>
          </WorkspaceShell>
        </WorkspaceProviders>,
      );

      await waitFor(() => expect(issuesCalls).toBe(1));
      expect(receivedEvents).toEqual([{ 'acc-1': 3 }]);

      // visibilitychange (visible) -> increments issuesCalls to 2
      nowMs = 11_000;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitFor(() => expect(issuesCalls).toBe(2));

      // focus 100ms later (< 500ms) -> deduplicated, MUST NOT call fetchNavigationIssues again
      nowMs = 11_100;
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
      await flushMicrotasks();
      expect(issuesCalls).toBe(2);

      // focus 600ms after visibilitychange (>= 500ms) -> allowed, increments to 3
      nowMs = 11_600;
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
      await waitFor(() => expect(issuesCalls).toBe(3));
    } finally {
      window.removeEventListener('net-age-counts-updated', onNetAgeUpdated);
    }
  });

  it('R-L02: NetAgePage receives net-age-counts-updated dispatched by WorkspaceShell and updates account badges', async () => {
    installPageMeta({ routeKey: 'net-age', workspace: 'net-age', feature: 'net-age' });
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('min-width'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));

    let navCounts: Record<string, number> = { 'acc-1': 0 };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/navigation/issues') {
        return jsonResponse({
          counts: {},
          coupon_reminders: { accounts: {}, total: 0 },
          member_benefit_counts: {},
          net_age_counts: navCounts,
          checked_at: '2026-11-27T09:00:00+08:00',
        });
      }
      const shell = commonShellResponse(url);
      if (shell) return shell;
      if (url === '/api/net-age/accounts') {
        return jsonResponse({
          accounts: [
            { id: 'acc-1', name: '网龄联调号', phone_masked: '138****0001', logged_in: true, status: 'active' },
          ],
          available_counts: { 'acc-1': 0 },
        });
      }
      if (url === '/api/net-age/surprise/auto') {
        return jsonResponse({ enabled: true, active: true, accounts: [] });
      }
      if (url === '/api/seven-day/status') {
        return jsonResponse({ error: 'disabled' }, 404);
      }
      if (url.startsWith('/api/net-age/status')) {
        return jsonResponse({ age: '6年', level: 'V3', available_count: 0, rows: {} });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <NetAgePage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('网龄联调号')).toBeInTheDocument();

    // Backend reports 4 available benefits -> WorkspaceShell refreshes issues & dispatches net-age-counts-updated -> NetAgePage updates badge to 4
    navCounts = { 'acc-1': 4 };
    await act(async () => {
      window.dispatchEvent(new Event('net-age-counts-changed'));
    });

    await waitFor(() => {
      const railBadge = document.querySelector('.ws-account-layout .ant-badge-count');
      expect(railBadge?.textContent).toBe('4');
    });
  });

  /* ==================== R-L02: Throwing WebStorage tolerance ==================== */

  it('R-L02: throwing localStorage/sessionStorage does not crash WorkspaceShell, UpdateNotifier, CheckinPage, or LingxiChatPage', async () => {
    installPageMeta({ routeKey: 'checkin', workspace: 'checkin', feature: 'checkin' });

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/updates') {
        return jsonResponse({
          current_version: '2.1.0',
          platform: 'source',
          available: true,
          checking: false,
          checked_at: 1700000000,
          next_check_at: 1700003600,
          error: '',
          retry_after: 0,
          release: {
            version: '2.2.0',
            tag: 'v2.2.0',
            title: 'v2.2.0',
            notes: 'Notes',
            published_at: '2026-11-27T00:00:00Z',
            url: 'https://github.com/ddahang/cmcc_workspace/releases',
            assets: [],
            source_url: 'https://github.com/ddahang/cmcc_workspace/releases',
          },
          recommended: null,
          releases_url: 'https://github.com/ddahang/cmcc_workspace/releases',
        });
      }
      const shell = commonShellResponse(url);
      if (shell) return shell;
      if (url.startsWith('/api/checkin/status')) {
        return jsonResponse({
          accounts: [
            { id: 'chk-1', name: '签到号', phone_masked: '138****0001', logged_in: true, status: 'active' },
          ],
          tasks: [],
          products: [],
          automation: { signin_enabled: true, signin_time: '08:00', flash_enabled: false, flash_time: '12:00:00', product_id: '', burst_count: 40, burst_interval: 0.05 },
          server_time: '2026-11-27T09:00:00+08:00',
        });
      }
      if (url === '/api/logins') {
        return jsonResponse({
          accounts: [
            { id: 'chat-1', name: '对话号', phone_masked: '139****0001', logged_in: true, status: 'active' },
          ],
          active_id: 'chat-1',
          storage: 'sqlite',
          warning: '',
        });
      }
      if (url === '/api/login/select') {
        return jsonResponse({ has_credentials: true, verified: true, phone_masked: '139****0001' });
      }
      return jsonResponse({});
    });

    // 1. WorkspaceShell + UpdateNotifier
    const shellView = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <WorkspaceShell title="安全存储测试">
          <div>STORAGE_SAFE_SHELL</div>
        </WorkspaceShell>
      </WorkspaceProviders>,
    );
    expect(await screen.findByText('STORAGE_SAFE_SHELL')).toBeInTheDocument();
    expect(await screen.findByText('发现新版本 v2.2.0')).toBeInTheDocument();
    fireEvent.click(screen.getByText('查看更新').closest('button')!);
    expect(await screen.findByText('版本与更新')).toBeInTheDocument();
    shellView.unmount();

    // 2. Standalone UpdateNotifier
    const updateView = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <UpdateNotifier />
      </WorkspaceProviders>,
    );
    expect(await screen.findByText('v2.1.0')).toBeInTheDocument();
    updateView.unmount();

    // 3. CheckinPage
    const checkinView = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <CheckinPage />
      </WorkspaceProviders>,
    );
    expect((await screen.findAllByText(/138\*\*\*\*0001/)).length).toBeGreaterThanOrEqual(1);
    checkinView.unmount();

    // 4. LingxiChatPage
    const chatView = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <LingxiChatPage />
      </WorkspaceProviders>,
    );
    expect(await screen.findByText(/已连接 · 139\*\*\*\*0001/)).toBeInTheDocument();
    chatView.unmount();
  });

  /* ==================== R-L02: StarDayPage ==================== */

  it('R-L02: StarDayPage SMS typing keeps 1s interval intact, unmount aborts catalog, settings double-click sends 1 POST', async () => {
    installPageMeta({ routeKey: 'star-day', workspace: 'star-day', feature: 'star-day' });
    const settingsDeferred = createDeferred<Response>();
    let settingsPostCount = 0;
    let catalogSignal: AbortSignal | undefined;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellResponse(url);
      if (shell) return shell;
      if (url === '/api/star-day/open') return jsonResponse({ ok: true });
      if (url === '/api/star-day/status') {
        return jsonResponse({
          accounts: [
            {
              id: 'sd-1',
              name: '星动号',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              state: 'auth_failed',
              today_state: 'unknown',
              month_claimed: false,
              history: [],
            },
            {
              id: 'sd-2',
              name: '星动正常号',
              phone_masked: '138****0002',
              logged_in: true,
              status: 'active',
              state: 'ready',
              today_state: 'pending',
              month_claimed: false,
              history: [],
            },
          ],
          products: [],
          jobs: [],
          settings: { signin_enabled: true, signin_time: '00:01', session_prepare_time: '09:30' },
          server_time: '2026-11-27T09:00:00+08:00',
        });
      }
      if (url === '/api/csrf') {
        return jsonResponse({ csrf_token: 'wave2db-csrf-token' });
      }
      if (url === '/api/star-day/settings') {
        settingsPostCount += 1;
        return settingsDeferred.promise;
      }
      if (url.startsWith('/api/star-day/products')) {
        catalogSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => {
          // keep pending until unmount aborts
        });
      }
      return jsonResponse({});
    });

    const setIntervalSpy = vi.spyOn(window, 'setInterval');

    const { unmount } = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <StarDayPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('138****0001')).toBeInTheDocument();

    // 1. Open SMS modal and type 6 digits — 1000ms interval must be registered ONCE, not recreated per keystroke
    const moreButtons = screen.getAllByText('更多').map((el) => el.closest('button')!);
    fireEvent.click(moreButtons[0]!);
    fireEvent.click(await screen.findByText('短信登录恢复'));
    const codeInput = await screen.findByPlaceholderText('输入 6 位短信验证码');

    const intervalsAfterOpen = setIntervalSpy.mock.calls.filter((c) => c[1] === 1000).length;
    expect(intervalsAfterOpen).toBe(1);

    fireEvent.change(codeInput, { target: { value: '1' } });
    fireEvent.change(codeInput, { target: { value: '12' } });
    fireEvent.change(codeInput, { target: { value: '123456' } });

    const intervalsAfterTyping = setIntervalSpy.mock.calls.filter((c) => c[1] === 1000).length;
    expect(intervalsAfterTyping).toBe(1);

    // Close SMS modal
    fireEvent.click(screen.getByText('取 消').closest('button')!);

    // 2. Open Settings modal and synchronously double-click 保存设置 -> only 1 POST
    fireEvent.click(screen.getByText('自动设置').closest('button')!);
    const saveBtn = (await screen.findByText('保存设置')).closest('button')!;
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);
    await waitFor(() => expect(settingsPostCount).toBe(1));

    await act(async () => {
      settingsDeferred.resolve(jsonResponse({ message: '设置已保存' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText('设置已保存')).toBeInTheDocument());

    // 3. Open immediate claim modal (triggers fetchStarDayProducts) and unmount mid-flight -> signal aborted
    const freshMoreButtons = screen.getAllByText('更多').map((el) => el.closest('button')!);
    fireEvent.click(freshMoreButtons[1]!);
    const claimMenuItems = await screen.findAllByText('立即领取权益');
    fireEvent.click(claimMenuItems[claimMenuItems.length - 1]!);
    await waitFor(() => expect(catalogSignal).toBeDefined());
    expect(catalogSignal!.aborted).toBe(false);

    unmount();
    expect(catalogSignal!.aborted).toBe(true);
  });

  /* ==================== R-L02: LingxiChatPage ==================== */

  it('R-L02: LingxiChatPage ignores post-unmount connectAccount and prevents synchronous double-connect', async () => {
    installPageMeta({ routeKey: 'lingxi-chat', workspace: 'lingxi-chat', feature: 'lingxi' });
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('min-width'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    const connectDeferred = createDeferred<Response>();
    let loginPostCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellResponse(url);
      if (shell) return shell;
      if (url === '/api/logins') {
        return jsonResponse({
          accounts: [
            { id: 'lc-1', name: '灵犀一号', phone_masked: '139****0001', logged_in: true, status: 'active' },
            { id: 'lc-2', name: '灵犀二号', phone_masked: '139****0002', logged_in: true, status: 'active' },
          ],
          active_id: 'lc-1',
          storage: 'sqlite',
          warning: '',
        });
      }
      if (url === '/api/login/select') {
        loginPostCount += 1;
        return connectDeferred.promise;
      }
      return jsonResponse({});
    });

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    const { unmount } = render(
      <WorkspaceProviders nonce="wave2db-nonce" motion={false}>
        <LingxiChatPage />
      </WorkspaceProviders>,
    );

    await waitFor(() => expect(loginPostCount).toBe(1));

    // Clicking second account synchronously while switching is in-flight must NOT fire a second login POST
    const secondAccountBtn = await screen.findByText('灵犀二号');
    fireEvent.click(secondAccountBtn);
    expect(loginPostCount).toBe(1);

    // Unmount while connectAccount is still in-flight
    unmount();

    await act(async () => {
      connectDeferred.resolve(
        jsonResponse({ has_credentials: true, verified: true, phone_masked: '139****0001' }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Post-unmount connectAccount must NOT persist sessionStorage or update unmounted state
    const chatSessionWrites = setItemSpy.mock.calls.filter((c) => c[0] === 'lingxi-login');
    expect(chatSessionWrites).toEqual([]);
  });
});
