import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckinStatusResponse } from '../api/checkin';
import type { MemberBenefitsStatusResponse } from '../api/memberBenefits';
import type { AccountPublic } from '../api/types';
import { WORKSPACE_EVENTS, buildAccountManagerUrl } from '../core/events';
import { clearWorkspaceCsrfCache, resetHttpStateForTest } from '../core/http';
import { setRuntimePageContext } from '../core/meta';
import { WorkspaceProviders } from '../core/providers';
import { parseSafeInternalPath } from '../core/url';
import { FeatureDisabledPage } from '../entries/feature-disabled';
import { AccountsPage, parseSafeReturnUrl } from '../pages/accounts/AccountsPage';
import { CheckinPage } from '../pages/checkin/CheckinPage';
import { LingxiChatPage } from '../pages/lingxi-chat/LingxiChatPage';
import { MemberBenefitsPage } from '../pages/member-benefits/MemberBenefitsPage';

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

function getHeader(init: RequestInit | undefined, key: string): string {
  const headers = init?.headers;
  if (!headers) return '';
  if (headers instanceof Headers) return headers.get(key) ?? '';
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === key.toLowerCase());
    return found?.[1] ?? '';
  }
  const record = headers as Record<string, string>;
  const match = Object.keys(record).find((k) => k.toLowerCase() === key.toLowerCase());
  return match ? (record[match] ?? '') : '';
}

function installPageMeta(page: Record<string, unknown>, csrfToken = 'coverage-csrf-token'): void {
  document.head.innerHTML = '';
  const pageMeta = document.createElement('meta');
  pageMeta.name = 'workspace-page';
  pageMeta.content = JSON.stringify(page);
  document.head.append(pageMeta);

  const nonceMeta = document.createElement('meta');
  nonceMeta.name = 'workspace-csp-nonce';
  nonceMeta.content = 'coverage-gap-nonce';
  document.head.append(nonceMeta);

  const featuresMeta = document.createElement('meta');
  featuresMeta.name = 'workspace-features';
  featuresMeta.content = JSON.stringify([]);
  document.head.append(featuresMeta);

  const networkMeta = document.createElement('meta');
  networkMeta.name = 'workspace-network';
  networkMeta.content = JSON.stringify({
    active: { ipv4: true, ipv6: false },
    listening: { ipv4: ['http://127.0.0.1:5500/'], ipv6: [] },
  });
  document.head.append(networkMeta);

  if (csrfToken) {
    const csrfMeta = document.createElement('meta');
    csrfMeta.name = 'workspace-csrf-token';
    csrfMeta.content = csrfToken;
    document.head.append(csrfMeta);
  }
}

function commonShellResponse(url: string): Response | null {
  if (url === '/api/features') {
    return jsonResponse({ features: [], default_order: [] });
  }
  if (url === '/api/navigation/issues') {
    return jsonResponse({
      counts: {},
      coupon_reminders: { accounts: {}, total: 0 },
      member_benefit_counts: {},
      net_age_counts: {},
      checked_at: '2026-11-27T10:00:00+08:00',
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

async function flushMicrotasks(rounds = 4): Promise<void> {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  });
}

function normalizeText(el: Element): string {
  return (el.textContent ?? '').replace(/\s+/g, '');
}

function findButton(label: string, root: ParentNode = document): HTMLButtonElement {
  const normalized = label.replace(/\s+/g, '');
  const match = [...root.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
    normalizeText(btn).includes(normalized),
  );
  if (!match) {
    throw new Error(`Button matching "${label}" not found`);
  }
  return match;
}

function findTab(label: string, root: ParentNode = document): HTMLElement {
  const normalized = label.replace(/\s+/g, '');
  const match = [...root.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) =>
    normalizeText(el).includes(normalized),
  );
  if (!match) {
    throw new Error(`Tab matching "${label}" not found`);
  }
  return match;
}

function findLink(label: string, root: ParentNode = document): HTMLAnchorElement | null {
  const normalized = label.replace(/\s+/g, '');
  return (
    [...root.querySelectorAll<HTMLAnchorElement>('a')].find((el) =>
      normalizeText(el).includes(normalized),
    ) ?? null
  );
}

function findRailAccountButton(name: string): HTMLButtonElement {
  const normalized = name.replace(/\s+/g, '');
  const match = [...document.querySelectorAll<HTMLButtonElement>('button.ws-rail-item')].find(
    (btn) => normalizeText(btn).includes(normalized),
  );
  if (!match) {
    throw new Error(`AccountRail button matching "${name}" not found`);
  }
  return match;
}

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of events) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

const ACCOUNT_A: AccountPublic = {
  id: 'acc-a',
  name: '测试主号A',
  phone_masked: '138****0001',
  logged_in: true,
  created_at: 1732670000,
  status: 'active',
  message: '登录有效',
  credential_revision: 1,
};

const ACCOUNT_B: AccountPublic = {
  id: 'acc-b',
  name: '测试副号B',
  phone_masked: '139****0002',
  logged_in: true,
  created_at: 1732671000,
  status: 'active',
  message: '登录有效',
  credential_revision: 1,
};

describe('P2 Wave 2E (R-M15): Coverage gap closure for 7 pages & entries', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetHttpStateForTest();
    clearWorkspaceCsrfCache();
    setRuntimePageContext(null);
    window.history.replaceState({}, '', '/');
    sessionStorage.clear();
    localStorage.clear();
    document.head.innerHTML = '';
    delete document.documentElement.dataset.theme;
    // Desktop viewport matchMedia (lg+ active for AccountRail button rail; light system theme)
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches:
        query.includes('min-width')
        && !query.includes('max-width')
        && !query.includes('prefers-color-scheme: dark'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    consoleErrorSpy = vi.spyOn(console, 'error');
  });

  afterEach(() => {
    const actWarnings = (consoleErrorSpy.mock.calls as unknown[][])
      .map((args: unknown[]) => args.map((item: unknown) => String(item)).join(' '))
      .filter(
        (msg: string) =>
          msg.includes('not wrapped in act')
          || msg.includes('unmounted component')
          || msg.includes('Can\'t perform a React state update'),
      );
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetHttpStateForTest();
    clearWorkspaceCsrfCache();
    setRuntimePageContext(null);
    window.history.replaceState({}, '', '/');
    sessionStorage.clear();
    localStorage.clear();
    document.head.innerHTML = '';
    expect(actWarnings).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // 1. AccountsPage
  // ---------------------------------------------------------------------------
  describe('1. AccountsPage', () => {
    it('renders account list, safe ?return=/coupons link, and refreshes via /api/logins', async () => {
      window.history.replaceState({}, '', '/accounts?return=/coupons');
      installPageMeta({ routeKey: 'accounts', workspace: 'accounts', feature: 'accounts' });

      let loginsCalls = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        const shell = commonShellResponse(url);
        if (shell) return shell;
        if (url === '/api/logins') {
          loginsCalls += 1;
          const accounts = loginsCalls === 1 ? [ACCOUNT_A] : [ACCOUNT_A, ACCOUNT_B];
          return jsonResponse({
            accounts,
            active_id: ACCOUNT_A.id,
            storage: 'sqlite',
            warning: '',
          });
        }
        return jsonResponse({});
      });

      render(
        <WorkspaceProviders nonce="coverage-gap-nonce" motion={false}>
          <AccountsPage />
        </WorkspaceProviders>,
      );

      await waitFor(() => {
        expect(screen.getByText('测试主号A')).toBeInTheDocument();
      });
      expect(screen.getByText('138****0001')).toBeInTheDocument();

      const returnLink = findLink('返回原页面');
      expect(returnLink).not.toBeNull();
      expect(returnLink).toHaveAttribute('href', '/coupons');
      expect(loginsCalls).toBe(1);

      await act(async () => {
        fireEvent.click(findButton('刷新列表'));
      });

      await waitFor(() => {
        expect(loginsCalls).toBeGreaterThanOrEqual(2);
        expect(screen.getByText('测试副号B')).toBeInTheDocument();
      });
      expect(screen.getByText('139****0002')).toBeInTheDocument();
      await flushMicrotasks();
    });

    it('hides 返回原页面 link when ?return=/a/..//evil.com is malicious and unmounts cleanly mid-load', async () => {
      window.history.replaceState({}, '', '/accounts?return=/a/..//evil.com');
      installPageMeta({ routeKey: 'accounts', workspace: 'accounts', feature: 'accounts' });

      const pendingLogins = createDeferred<Response>();
      vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
        const url = typeof input === 'string' ? input : input.toString();
        const shell = commonShellResponse(url);
        if (shell) return Promise.resolve(shell);
        if (url === '/api/logins') return pendingLogins.promise;
        return Promise.resolve(jsonResponse({}));
      });

      const { unmount } = render(
        <WorkspaceProviders nonce="coverage-gap-nonce" motion={false}>
          <AccountsPage />
        </WorkspaceProviders>,
      );

      expect(findLink('返回原页面')).toBeNull();
      expect(parseSafeReturnUrl('/a/..//evil.com')).toBeUndefined();
      expect(parseSafeReturnUrl('/coupons?state=available')).toBe('/coupons?state=available');

      unmount();
      pendingLogins.resolve(
        jsonResponse({ accounts: [ACCOUNT_A], active_id: ACCOUNT_A.id, storage: 'sqlite', warning: '' }),
      );
      await flushMicrotasks();
    });
  });

  // ---------------------------------------------------------------------------
  // 2. CheckinPage (including BeansTab, PartnersTab, TeamsTab)
  // ---------------------------------------------------------------------------
  describe('2. CheckinPage + BeansTab + PartnersTab + TeamsTab', () => {
    function buildCheckinStatus(): CheckinStatusResponse {
      return {
        accounts: [
          {
            ...ACCOUNT_A,
            today_state: 'unsigned',
            month_count: 6,
            last_signin_at: '2026-11-26T08:05:00+08:00',
            signin_message: '今日尚未签到',
            flash_kind: 'weekly',
            flash_state: 'available',
            flash_message: '本周可参与秒杀',
          },
          {
            ...ACCOUNT_B,
            today_state: 'signed',
            month_count: 12,
            last_signin_at: '2026-11-27T08:01:00+08:00',
            signin_message: '今日已完成签到',
            flash_kind: 'weekly',
            flash_state: 'already_claimed',
            flash_message: '本周已领取',
          },
        ],
        tasks: [],
        products: [],
        automation: {
          signin_enabled: true,
          signin_time: '08:00',
          flash_enabled: false,
          flash_time: '12:00:00',
          product_id: '',
          burst_count: 40,
          burst_interval: 0.05,
        },
        calibration: { state: 'ready', offset_ms: 12.5, samples: 3 },
        team_awards: { checking: 0, claimed: 2, unconfirmed: 0 },
        server_time: '2026-11-27T10:00:00+08:00',
      };
    }

    it('renders tabs, switches to BeansTab (/api/checkin/beans), and protects account-switch race', async () => {
      installPageMeta({
        routeKey: 'checkin',
        workspace: 'checkin',
        feature: 'checkin',
        partnerLoginsEnabled: true,
      });

      const slowBeansA = createDeferred<Response>();
      let beansACount = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        const shell = commonShellResponse(url);
        if (shell) return shell;

        if (url.startsWith('/api/checkin/status')) {
          return jsonResponse(buildCheckinStatus());
        }
        if (url === '/api/checkin/beans?login_id=acc-a') {
          beansACount += 1;
          if (beansACount === 1) {
            return jsonResponse({
              balance: 320,
              earned: 450,
              spent: 130,
              tasks: [
                {
                  id: 'bean-t1',
                  name: '浏览推荐活动页',
                  group: '日常领豆',
                  reward: 30,
                  state: 'claimable',
                  automatic: true,
                  progress: 1,
                  target: 1,
                },
              ],
              prizes: [{ id: 'p-1', name: '1 元话费券', cost: 200, state: 'available' }],
              tasks_available: true,
              message: '已同步账号 A AI 豆状态。',
            });
          }
          return slowBeansA.promise;
        }
        if (url === '/api/checkin/beans?login_id=acc-b') {
          return jsonResponse({
            balance: 880,
            earned: 900,
            spent: 20,
            tasks: [
              {
                id: 'bean-t2',
                name: '账号B专属领豆任务',
                group: '日常领豆',
                reward: 50,
                state: 'claimed',
                automatic: true,
                progress: 1,
                target: 1,
              },
            ],
            prizes: [],
            tasks_available: true,
            message: '已同步账号 B AI 豆状态。',
          });
        }
        if (url === '/api/checkin/beans/tasks') {
          return jsonResponse({ running: [], records: {} });
        }
        return jsonResponse({});
      });

      const { unmount } = render(
        <WorkspaceProviders nonce="coverage-gap-nonce" motion={false}>
          <CheckinPage />
        </WorkspaceProviders>,
      );

      await waitFor(() => {
        expect(screen.getByText(/测试主号A · 138\*\*\*\*0001/)).toBeInTheDocument();
      });
      expect(findTab('AI 豆任务与兑换')).toBeInTheDocument();
      expect(findTab('组团签到')).toBeInTheDocument();
      expect(findTab('合作方登录')).toBeInTheDocument();

      // Switch to BeansTab -> fetches /api/checkin/beans?login_id=acc-a
      await act(async () => {
        fireEvent.click(findTab('AI 豆任务与兑换'));
      });
      await waitFor(() => {
        expect(screen.getByText('浏览推荐活动页')).toBeInTheDocument();
      });
      expect(screen.getByText('320')).toBeInTheDocument();

      // Trigger refresh on acc-a (returns slowBeansA), then immediately switch to acc-b
      const beansPanel = screen.getByText('浏览推荐活动页').closest<HTMLElement>('[role="tabpanel"]');
      expect(beansPanel).not.toBeNull();
      await act(async () => {
        fireEvent.click(findButton('刷新', beansPanel!));
      });
      await act(async () => {
        fireEvent.click(findRailAccountButton('测试副号B'));
      });
      await waitFor(() => {
        expect(screen.getByText('880')).toBeInTheDocument();
        expect(screen.getByText('账号B专属领豆任务')).toBeInTheDocument();
      });

      // Resolve stale acc-a response late -> must NOT overwrite acc-b!
      await act(async () => {
        slowBeansA.resolve(
          jsonResponse({
            balance: 9999,
            earned: 9999,
            spent: 0,
            tasks: [
              {
                id: 'stale-task',
                name: '过期串号任务',
                reward: 10,
                state: 'claimable',
                automatic: true,
              },
            ],
            prizes: [],
            message: '过期响应',
          }),
        );
      });
      await flushMicrotasks();
      expect(screen.queryByText('过期串号任务')).toBeNull();
      expect(screen.getByText('账号B专属领豆任务')).toBeInTheDocument();

      unmount();
      await flushMicrotasks();
    });

    it('switches to PartnersTab (/api/checkin/partners), renders partner login cards, and checks partner with CSRF', async () => {
      installPageMeta({
        routeKey: 'checkin',
        workspace: 'checkin',
        feature: 'checkin',
        partnerLoginsEnabled: true,
      });

      const seenUrls: Array<{ url: string; method: string; csrf: string }> = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        seenUrls.push({ url, method, csrf: getHeader(init, 'X-CSRF-Token') });

        const shell = commonShellResponse(url);
        if (shell) return shell;

        if (url.startsWith('/api/checkin/status')) {
          return jsonResponse(buildCheckinStatus());
        }
        if (url === '/api/checkin/partners?login_id=acc-a') {
          return jsonResponse({
            services: [
              {
                service: 'baidu-map',
                title: '百度地图',
                state: 'saved',
                message: '已保存有效会话',
                checked_at: 1732670400,
                uid_hint: 'bd_****88',
                qr_available: true,
              },
              {
                service: 'taobao',
                title: '淘宝 / 菜鸟',
                state: 'needs_update',
                message: '请扫码更新合作方会话',
                checked_at: null,
                qr_available: true,
              },
            ],
            data_directory: '/data/lingxi',
          });
        }
        if (url === '/api/checkin/partners/check') {
          return jsonResponse({
            services: [
              {
                service: 'baidu-map',
                title: '百度地图',
                state: 'saved',
                message: '官方身份已复核',
                checked_at: 1732674000,
                uid_hint: 'bd_****88',
                qr_available: true,
              },
            ],
          });
        }
        return jsonResponse({});
      });

      const { unmount } = render(
        <WorkspaceProviders nonce="coverage-gap-nonce" motion={false}>
          <CheckinPage />
        </WorkspaceProviders>,
      );

      await waitFor(() => {
        expect(screen.getByText(/测试主号A · 138\*\*\*\*0001/)).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(findTab('合作方登录'));
      });
      await waitFor(() => {
        expect(screen.getByText('百度地图')).toBeInTheDocument();
        expect(screen.getByText('淘宝 / 菜鸟')).toBeInTheDocument();
      });
      expect(screen.getByText('已保存')).toBeInTheDocument();
      expect(screen.getByText('需要更新')).toBeInTheDocument();
      expect(seenUrls.some((r) => r.url === '/api/checkin/partners?login_id=acc-a')).toBe(true);

      const partnersPanel = screen.getByText('百度地图').closest<HTMLElement>('[role="tabpanel"]');
      expect(partnersPanel).not.toBeNull();
      await act(async () => {
        fireEvent.click(findButton('检查并更新', partnersPanel!));
      });
      await waitFor(() => {
        expect(screen.getByText('官方身份已验证，登录态已保存。')).toBeInTheDocument();
      });
      expect(seenUrls.find((r) => r.url === '/api/checkin/partners/check')).toEqual({
        url: '/api/checkin/partners/check',
        method: 'POST',
        csrf: 'coverage-csrf-token',
      });

      unmount();
      await flushMicrotasks();
    });

    it('switches to TeamsTab (/api/checkin/teams/*), renders team preview, checks awards with CSRF, and handles errors', async () => {
      installPageMeta({
        routeKey: 'checkin',
        workspace: 'checkin',
        feature: 'checkin',
        partnerLoginsEnabled: true,
      });

      const seenUrls: Array<{ url: string; method: string; csrf: string }> = [];
      let previewFail = false;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        seenUrls.push({ url, method, csrf: getHeader(init, 'X-CSRF-Token') });

        const shell = commonShellResponse(url);
        if (shell) return shell;

        if (url.startsWith('/api/checkin/status')) {
          return jsonResponse(buildCheckinStatus());
        }
        if (url === '/api/checkin/teams/preview') {
          if (previewFail) {
            return jsonResponse({ error: '官方组团接口暂不可用，请稍后重试。' }, 502);
          }
          return jsonResponse({
            plan_id: 'plan-202611',
            groups: [
              {
                existing: false,
                goal: 30,
                accounts: [
                  { id: 'acc-a', name: '测试主号A', month_count: 6 },
                  { id: 'acc-b', name: '测试副号B', month_count: 12 },
                ],
              },
            ],
            accounts: [
              {
                id: 'acc-a',
                name: '测试主号A',
                message: '可创建新团',
                members: 2,
                signed: 18,
                goal: 30,
              },
            ],
          });
        }
        if (url === '/api/checkin/teams/awards') {
          return jsonResponse({ queued: 1 });
        }
        return jsonResponse({});
      });

      const { unmount } = render(
        <WorkspaceProviders nonce="coverage-gap-nonce" motion={false}>
          <CheckinPage />
        </WorkspaceProviders>,
      );

      await waitFor(() => {
        expect(screen.getByText(/测试主号A · 138\*\*\*\*0001/)).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(findTab('组团签到'));
      });
      await waitFor(() => {
        expect(screen.getByText(/本月已领 2 个账号/)).toBeInTheDocument();
      });

      // Preview teams (POST /api/checkin/teams/preview with CSRF)
      await act(async () => {
        fireEvent.click(findButton('查询并预览'));
      });
      await waitFor(() => {
        expect(screen.getByText(/第 1 团 · 团长 测试主号A/)).toBeInTheDocument();
      });
      expect(screen.getByText(/可创建新团/)).toBeInTheDocument();
      expect(findButton('确认组队')).toBeInTheDocument();

      // Safe action: check team awards (POST /api/checkin/teams/awards with CSRF)
      await act(async () => {
        fireEvent.click(findButton('立即检查领奖'));
      });
      await waitFor(() => {
        expect(screen.getByText(/已安排 1 个账号检查/)).toBeInTheDocument();
      });
      expect(seenUrls.find((r) => r.url === '/api/checkin/teams/preview')?.csrf).toBe(
        'coverage-csrf-token',
      );
      expect(seenUrls.find((r) => r.url === '/api/checkin/teams/awards')?.csrf).toBe(
        'coverage-csrf-token',
      );

      // Preview failure renders error alert cleanly
      previewFail = true;
      await act(async () => {
        fireEvent.click(findButton('查询并预览'));
      });
      await waitFor(() => {
        expect(screen.getByText('官方组团接口暂不可用，请稍后重试。')).toBeInTheDocument();
      });

      unmount();
      await flushMicrotasks();
    });
  });

  // ---------------------------------------------------------------------------
  // 3. LingxiChatPage
  // ---------------------------------------------------------------------------
  describe('3. LingxiChatPage', () => {
    it('connects account, streams SSE with X-CSRF-Token, isolates accounts under stale status, and aborts on unmount', async () => {
      installPageMeta({ routeKey: 'lingxi-chat', workspace: 'lingxi-chat', feature: 'lingxi-chat' });

      const staleStatusA = createDeferred<Response>();
      const capturedChatRequests: Array<{ csrf: string; body: Record<string, unknown> }> = [];
      let activeAbortSignal: AbortSignal | undefined;
      let chatCallCount = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const shell = commonShellResponse(url);
        if (shell) return shell;

        if (url === '/api/logins') {
          return jsonResponse({
            accounts: [ACCOUNT_A, ACCOUNT_B],
            active_id: ACCOUNT_A.id,
            storage: 'sqlite',
            warning: '',
          });
        }
        if (url === '/api/login/select') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { id: string };
          expect(getHeader(init, 'X-CSRF-Token')).toBe('coverage-csrf-token');
          const masked = parsed.id === 'acc-b' ? ACCOUNT_B.phone_masked : ACCOUNT_A.phone_masked;
          return jsonResponse({
            has_credentials: true,
            verified: true,
            phone_masked: masked,
            login_id: parsed.id,
          });
        }
        if (url === '/api/status?login_id=acc-a') {
          return staleStatusA.promise;
        }
        if (url === '/api/status?login_id=acc-b') {
          return jsonResponse({
            has_credentials: true,
            verified: true,
            phone_masked: ACCOUNT_B.phone_masked,
            login_id: 'acc-b',
          });
        }
        if (url === '/api/chat') {
          chatCallCount += 1;
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          capturedChatRequests.push({ csrf: getHeader(init, 'X-CSRF-Token'), body });
          if (chatCallCount === 1) {
            return sseResponse([
              'data: {"type":"progress","text":"正在查询余额…"}\n\n',
              'data: {"type":"delta","text":"本月话费"}\n\n',
              'data: {"type":"delta","text":"余额 88.50 元。"}\n\n',
              'data: {"type":"done"}\n\n',
            ]);
          }
          // Second stream stays open until unmount aborts it
          activeAbortSignal = init?.signal ?? undefined;
          const openStream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"正在生成…"}\n\n'));
              init?.signal?.addEventListener('abort', () => {
                controller.error(new DOMException('Aborted', 'AbortError'));
              });
            },
          });
          return new Response(openStream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          });
        }
        return jsonResponse({});
      });

      const { unmount } = render(
        <WorkspaceProviders nonce="coverage-gap-nonce" motion={false}>
          <LingxiChatPage />
        </WorkspaceProviders>,
      );

      // Account selector & connected state
      await waitFor(() => {
        expect(screen.getByText('已连接 · 138****0001')).toBeInTheDocument();
      });

      const composer = screen.getByPlaceholderText(/输入你想发送的文字/);
      await act(async () => {
        fireEvent.change(composer, { target: { value: '查一下本月话费' } });
      });
      await act(async () => {
        fireEvent.click(findButton('发送'));
      });

      await waitFor(() => {
        expect(screen.getByText('本月话费余额 88.50 元。')).toBeInTheDocument();
      });
      expect(screen.getByText('查一下本月话费')).toBeInTheDocument();
      expect(capturedChatRequests[0]).toEqual({
        csrf: 'coverage-csrf-token',
        body: { message: '查一下本月话费', login_id: 'acc-a' },
      });

      // Switch to Account B while acc-a's post-stream /api/status?login_id=acc-a is still pending
      await act(async () => {
        fireEvent.click(findRailAccountButton('测试副号B'));
      });
      await waitFor(() => {
        expect(screen.getByText('已连接 · 139****0002')).toBeInTheDocument();
      });
      // Account A's messages must NOT leak into Account B
      expect(screen.queryByText('本月话费余额 88.50 元。')).toBeNull();
      expect(screen.getByText(/有什么想问灵犀/)).toBeInTheDocument();

      // Resolve stale acc-a status with disconnected state -> must NOT clobber acc-b
      await act(async () => {
        staleStatusA.resolve(
          jsonResponse({
            has_credentials: false,
            verified: false,
            phone_masked: ACCOUNT_A.phone_masked,
            login_id: 'acc-a',
          }),
        );
      });
      await flushMicrotasks();
      expect(screen.getByText('已连接 · 139****0002')).toBeInTheDocument();

      // Start a streaming request on Account B, then unmount mid-stream -> AbortController aborts cleanly
      await act(async () => {
        fireEvent.change(screen.getByPlaceholderText(/输入你想发送的文字/), {
          target: { value: '测试卸载中断' },
        });
      });
      await act(async () => {
        fireEvent.click(findButton('发送'));
      });
      await waitFor(() => {
        expect(screen.getByText('正在生成…')).toBeInTheDocument();
      });
      expect(activeAbortSignal).toBeDefined();
      expect(activeAbortSignal?.aborted).toBe(false);

      unmount();
      expect(activeAbortSignal?.aborted).toBe(true);
      await flushMicrotasks();
    });
  });

  // ---------------------------------------------------------------------------
  // 4. MemberBenefitsPage
  // ---------------------------------------------------------------------------
  describe('4. MemberBenefitsPage', () => {
    function buildBenefitsA(): MemberBenefitsStatusResponse {
      return {
        products: [
          {
            key: 'suixin-1',
            name: '全网随心选月包',
            claim_status: 'available',
            claim_label: '可领取',
            can_claim: true,
            options: [{ id: 'sx-opt-1', name: '网易云音乐月卡', can_claim: true }],
          },
        ],
        members: [
          {
            id: 'mem-a',
            name: '动感地带芒果卡',
            url: 'https://touch.10086.cn/member/a',
            benefits: [
              {
                key: 'benefit-elig',
                name: '自选视频会员',
                kind: '月卡',
                claimed: false,
                remaining: 1,
                selection: {
                  can_check: true,
                  url: 'https://touch.10086.cn/member/a/select',
                  offers: [{ id: 'sku-iqiyi', name: '爱奇艺月卡', price_cents: 0, can_claim: true }],
                },
              },
              {
                key: 'benefit-campus',
                name: '校园福袋',
                kind: '福袋',
                claim_flow: 'campus',
                claimed: false,
                remaining: 1,
                offers: [{ id: 'sku-bag-1', name: '校园流量福袋', can_claim: true }],
              },
            ],
          },
        ],
      };
    }

    it('renders account list & offers, checks offer eligibility, and sends X-CSRF-Token on wizard prepare', async () => {
      installPageMeta({
        routeKey: 'member-benefits',
        workspace: 'member-benefits',
        feature: 'member-benefits',
      });

      const seenPostHeaders: Array<{ url: string; csrf: string }> = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'POST') {
          seenPostHeaders.push({ url, csrf: getHeader(init, 'X-CSRF-Token') });
        }

        const shell = commonShellResponse(url);
        if (shell) return shell;

        if (url === '/api/logins') {
          return jsonResponse({
            accounts: [ACCOUNT_A, ACCOUNT_B],
            active_id: ACCOUNT_A.id,
            storage: 'sqlite',
            warning: '',
          });
        }
        if (url === '/api/member-benefits/status?login_id=acc-a') {
          return jsonResponse(buildBenefitsA());
        }
        if (url.startsWith('/api/member-benefits/offers?')) {
          return jsonResponse({
            eligibility: { eligible: true, message: '核对通过：本月可领取爱奇艺月卡' },
            url: 'https://touch.10086.cn/member/a/confirm',
          });
        }
        if (url === '/api/member-benefits/campus/prepare') {
          return jsonResponse({
            preparation_id: 'prep-1',
            operation_id: 'op-1',
            agreement_name: '校园福袋领取协议',
            agreement: '测试协议正文内容',
          });
        }
        return jsonResponse({});
      });

      const { unmount } = render(
        <WorkspaceProviders nonce="coverage-gap-nonce" motion={false}>
          <MemberBenefitsPage />
        </WorkspaceProviders>,
      );

      await waitFor(() => {
        expect(screen.getByText('动感地带芒果卡')).toBeInTheDocument();
        expect(screen.getByText('全网随心选月包')).toBeInTheDocument();
      });

      // Check offer eligibility (GET /api/member-benefits/offers)
      await act(async () => {
        fireEvent.click(findButton('核对领取资格'));
      });
      await waitFor(() => {
        expect(screen.getByText('核对通过：本月可领取爱奇艺月卡')).toBeInTheDocument();
      });
      const confirmLink = findLink('到官方确认');
      expect(confirmLink).not.toBeNull();
      expect(confirmLink).toHaveAttribute('href', 'https://touch.10086.cn/member/a/confirm');

      // Open Campus claim wizard & run read-only prepare step -> verifies X-CSRF-Token on POST
      await act(async () => {
        fireEvent.click(findButton('选择福袋商品'));
      });
      await waitFor(() => {
        expect(findButton('下一步：核对资格与协议')).toBeInTheDocument();
      });
      await act(async () => {
        fireEvent.click(findButton('下一步：核对资格与协议'));
      });
      await waitFor(() => {
        expect(screen.getByText('请核对说明与协议后获取短信验证码。')).toBeInTheDocument();
      });
      expect(seenPostHeaders).toContainEqual({
        url: '/api/member-benefits/campus/prepare',
        csrf: 'coverage-csrf-token',
      });

      unmount();
      await flushMicrotasks();
    });

    it('handles account switch race without cross-contamination and displays 401/error gracefully', async () => {
      installPageMeta({
        routeKey: 'member-benefits',
        workspace: 'member-benefits',
        feature: 'member-benefits',
      });

      const slowEligA = createDeferred<Response>();
      let statusBShouldFail = false;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        const shell = commonShellResponse(url);
        if (shell) return shell;

        if (url === '/api/logins') {
          return jsonResponse({
            accounts: [ACCOUNT_A, ACCOUNT_B],
            active_id: ACCOUNT_A.id,
            storage: 'sqlite',
            warning: '',
          });
        }
        if (url === '/api/member-benefits/status?login_id=acc-a') {
          return jsonResponse(buildBenefitsA());
        }
        if (url === '/api/member-benefits/status?login_id=acc-b') {
          if (statusBShouldFail) {
            return jsonResponse(
              { error: '该账号会员会话已过期，请重新登录。', code: 'MEMBER_SESSION_EXPIRED' },
              401,
            );
          }
          return jsonResponse({
            products: [],
            members: [
              {
                id: 'mem-b',
                name: '全球通尊享会员',
                benefits: [
                  {
                    key: 'benefit-b',
                    name: '机场贵宾厅权益',
                    kind: '月卡',
                    claimed: true,
                    claimed_products: ['龙腾出行券'],
                  },
                ],
              },
            ],
          });
        }
        if (url.startsWith('/api/member-benefits/offers?')) {
          return slowEligA.promise;
        }
        return jsonResponse({});
      });

      const { unmount } = render(
        <WorkspaceProviders nonce="coverage-gap-nonce" motion={false}>
          <MemberBenefitsPage />
        </WorkspaceProviders>,
      );

      await waitFor(() => {
        expect(screen.getByText('动感地带芒果卡')).toBeInTheDocument();
      });

      // Start a slow eligibility check on acc-a, then switch to acc-b before it resolves
      await act(async () => {
        fireEvent.click(findButton('核对领取资格'));
      });
      await act(async () => {
        fireEvent.click(findRailAccountButton('测试副号B'));
      });
      await waitFor(() => {
        expect(screen.getByText('全球通尊享会员')).toBeInTheDocument();
        expect(screen.getByText('龙腾出行券')).toBeInTheDocument();
      });

      // Late acc-a eligibility response must NOT contaminate acc-b
      await act(async () => {
        slowEligA.resolve(
          jsonResponse({
            eligibility: { eligible: true, message: '过期账号A串号结果' },
          }),
        );
      });
      await flushMicrotasks();
      expect(screen.queryByText('过期账号A串号结果')).toBeNull();

      // Failure path: refresh Account B returns 401 MEMBER_SESSION_EXPIRED -> error alert + relogin button
      statusBShouldFail = true;
      await act(async () => {
        fireEvent.click(findButton('刷新会员权益'));
      });
      await waitFor(() => {
        expect(screen.getByText('该账号会员会话已过期，请重新登录。')).toBeInTheDocument();
      });
      expect(findButton('恢复登录')).toBeInTheDocument();

      unmount();
      await flushMicrotasks();
    });
  });

  // ---------------------------------------------------------------------------
  // 5. feature-disabled entry
  // ---------------------------------------------------------------------------
  describe('5. feature-disabled entry', () => {
    it('renders disabled title, message, platform/home links, and toggles theme safely when localStorage throws', async () => {
      installPageMeta({ featureTitle: '星动日' }, '');
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('Storage disabled', 'SecurityError');
      });
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Storage disabled', 'SecurityError');
      });

      const { unmount } = render(<FeatureDisabledPage />);

      expect(screen.getByRole('heading', { level: 1, name: '星动日已关闭' })).toBeInTheDocument();
      expect(
        screen.getByText(/后台任务与业务请求已暂停，原配置和历史记录保留/),
      ).toBeInTheDocument();

      const platformLink = screen.getByRole('link', { name: '前往平台管理开启' });
      expect(platformLink).toHaveAttribute('href', '/platforms#feature-settings');
      const homeLink = screen.getByRole('link', { name: '返回工作台' });
      expect(homeLink).toHaveAttribute('href', '/');

      const darkBtn = screen.getByRole('button', { name: '深色' });
      const lightBtn = screen.getByRole('button', { name: '浅色' });
      const autoBtn = screen.getByRole('button', { name: '自动' });
      expect(lightBtn).toHaveAttribute('aria-pressed', 'true');
      expect(document.documentElement.dataset.theme).toBe('light');

      // Theme switching must not throw even though Storage.prototype.setItem throws SecurityError
      await act(async () => {
        fireEvent.click(darkBtn);
      });
      expect(darkBtn).toHaveAttribute('aria-pressed', 'true');
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content).toBe(
        'dark',
      );

      await act(async () => {
        fireEvent.click(autoBtn);
      });
      expect(autoBtn).toHaveAttribute('aria-pressed', 'true');
      expect(document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content).toBe(
        'light dark',
      );

      unmount();

      // Verify fallback title when featureTitle is absent
      installPageMeta({}, '');
      render(<FeatureDisabledPage />);
      expect(screen.getByRole('heading', { level: 1, name: '该功能已关闭' })).toBeInTheDocument();
    });
  });

  // ---------------------------------------------------------------------------
  // 6. account-bridge entry
  // ---------------------------------------------------------------------------
  describe('6. account-bridge entry', () => {
    it('mounts idempotently, handles click/custom events/BroadcastChannel messages, and enforces safe same-origin URLs', async () => {
      vi.resetModules();

      const assignSpy = vi.fn();
      const locationState = {
        origin: 'http://127.0.0.1:5500',
        pathname: '/coupons',
        search: '?state=available',
        hash: '#list',
        href: 'http://127.0.0.1:5500/coupons?state=available#list',
        assign: assignSpy,
        replace: vi.fn(),
        reload: vi.fn(),
      };
      const originalLocation = window.location;
      Object.defineProperty(window, 'location', {
        configurable: true,
        writable: true,
        value: locationState,
      });

      const postedMessages: unknown[] = [];
      let channelInstance: FakeBroadcastChannel | null = null;
      class FakeBroadcastChannel {
        readonly name: string;
        onmessage: ((event: MessageEvent) => void) | null = null;
        constructor(name: string) {
          this.name = name;
          channelInstance = this;
        }
        postMessage(data: unknown): void {
          postedMessages.push(data);
        }
        close(): void {}
      }
      vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);

      // Track listeners added by account-bridge so we can cleanly remove them after the test
      const docListeners: Array<[string, EventListenerOrEventListenerObject]> = [];
      const winListeners: Array<[string, EventListenerOrEventListenerObject]> = [];
      const origDocAdd = document.addEventListener.bind(document);
      const origWinAdd = window.addEventListener.bind(window);
      vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
        docListeners.push([type, listener]);
        origDocAdd(type, listener, options);
      });
      vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
        winListeners.push([type, listener]);
        origWinAdd(type, listener, options);
      });

      delete window.__LINGXI_ACCOUNT_BRIDGE_MOUNTED__;
      delete window.__LINGXI_ACCOUNT_BRIDGE__;
      delete window.requestSharedRelogin;
      delete window.publishAccountsChanged;

      try {
        const bridge = await import('../entries/account-bridge');
        const win = window as Window;

        expect(win.__LINGXI_ACCOUNT_BRIDGE_MOUNTED__).toBe(true);
        expect(win.__LINGXI_ACCOUNT_BRIDGE__?.openAccountManager).toBe(bridge.openAccountManager);
        expect(win.requestSharedRelogin).toBe(bridge.requestSharedRelogin);

        // Calling mountAccountBridge again must be a no-op (no duplicate listeners)
        const docCountBefore = docListeners.length;
        const winCountBefore = winListeners.length;
        bridge.mountAccountBridge();
        expect(docListeners.length).toBe(docCountBefore);
        expect(winListeners.length).toBe(winCountBefore);

        // 1) Click trigger [data-account-window] delegates cleanly and prevents default
        const trigger = document.createElement('a');
        trigger.href = 'https://evil.example/hijack';
        trigger.setAttribute('data-account-window', '1');
        trigger.dataset.accountRelogin = 'acc-42';
        document.body.append(trigger);
        const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
        trigger.dispatchEvent(clickEvent);
        trigger.remove();

        expect(clickEvent.defaultPrevented).toBe(true);
        expect(assignSpy).toHaveBeenCalledTimes(1);
        const clickTarget = String(assignSpy.mock.calls[0]?.[0] ?? '');
        expect(clickTarget.startsWith('/accounts?')).toBe(true);
        const clickParams = new URLSearchParams(clickTarget.slice('/accounts?'.length));
        expect(clickParams.get('relogin')).toBe('acc-42');
        expect(clickParams.get('return')).toBe('/coupons?state=available#list');
        // Resolved target MUST stay on the exact same origin
        expect(new URL(clickTarget, window.location.origin).origin).toBe(window.location.origin);

        // 2) CustomEvent WORKSPACE_EVENTS.openAccountManager routes with focus + message
        window.dispatchEvent(
          new CustomEvent(WORKSPACE_EVENTS.openAccountManager, {
            detail: { loginId: 'acc-9', message: '会话已过期' },
          }),
        );
        expect(assignSpy).toHaveBeenCalledTimes(2);
        const eventTarget = String(assignSpy.mock.calls[1]?.[0] ?? '');
        const eventParams = new URLSearchParams(eventTarget.slice('/accounts?'.length));
        expect(eventParams.get('focus')).toBe('acc-9');
        expect(eventParams.get('message')).toBe('会话已过期');
        expect(eventParams.get('return')).toBe('/coupons?state=available#list');

        // 3) requestSharedRelogin returns null and avoids self-loop when already on /accounts
        locationState.pathname = '/accounts';
        locationState.search = '';
        locationState.hash = '';
        const reloginResult = await win.requestSharedRelogin!('acc-7');
        expect(reloginResult).toBeNull();
        expect(assignSpy).toHaveBeenCalledTimes(3);
        expect(assignSpy.mock.calls[2]?.[0]).toBe('/accounts?relogin=acc-7');

        // 4) BroadcastChannel cross-tab message handling (accepts accounts-changed, ignores unknown)
        let accountsChangedCount = 0;
        const onAccountsChanged = () => {
          accountsChangedCount += 1;
        };
        origWinAdd(WORKSPACE_EVENTS.accountsChanged, onAccountsChanged);
        try {
          expect(channelInstance).not.toBeNull();
          channelInstance!.onmessage?.(
            new MessageEvent('message', { data: { type: 'unknown-injected-event' } }),
          );
          expect(accountsChangedCount).toBe(0);

          channelInstance!.onmessage?.(
            new MessageEvent('message', { data: { type: 'accounts-changed' } }),
          );
          expect(accountsChangedCount).toBe(1);

          win.publishAccountsChanged?.();
          expect(postedMessages).toEqual([{ type: 'accounts-changed' }]);
          expect(accountsChangedCount).toBe(2);
        } finally {
          window.removeEventListener(WORKSPACE_EVENTS.accountsChanged, onAccountsChanged);
        }

        // 5) Safe origin / return-URL boundary checks
        const generatedUrl = buildAccountManagerUrl({ loginId: 'acc-1' });
        expect(generatedUrl).toBe('/accounts?focus=acc-1');
        expect(parseSafeInternalPath('/coupons?state=available#list', ['/accounts'])).toBe(
          '/coupons?state=available#list',
        );
        expect(parseSafeInternalPath('https://evil.com/steal', ['/accounts'])).toBeNull();
        expect(parseSafeInternalPath('//evil.com/steal', ['/accounts'])).toBeNull();
        expect(parseSafeInternalPath('/a/..//evil.com/steal', ['/accounts'])).toBeNull();
        expect(parseSafeInternalPath('/\\evil.com/steal', ['/accounts'])).toBeNull();
        expect(parseSafeInternalPath('/accounts?relogin=1', ['/accounts'])).toBeNull();
      } finally {
        for (const [type, listener] of docListeners) {
          document.removeEventListener(type, listener);
        }
        for (const [type, listener] of winListeners) {
          window.removeEventListener(type, listener);
        }
        delete window.__LINGXI_ACCOUNT_BRIDGE_MOUNTED__;
        delete window.__LINGXI_ACCOUNT_BRIDGE__;
        delete window.requestSharedRelogin;
        delete window.publishAccountsChanged;
        Object.defineProperty(window, 'location', {
          configurable: true,
          writable: true,
          value: originalLocation,
        });
      }
    });
  });
});
