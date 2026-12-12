import { apiRequest } from '../core/http';
import type {
  FeaturesResponse,
  LoginsResponse,
  NavigationIssuesResponse,
  NetworkStatus,
  RechargeAccountsSummary,
  UpdateStatus,
} from './types';

export function fetchFeatures(signal?: AbortSignal): Promise<FeaturesResponse> {
  return apiRequest<FeaturesResponse>('/api/features', { signal });
}

export function fetchNavigationIssues(signal?: AbortSignal): Promise<NavigationIssuesResponse> {
  return apiRequest<NavigationIssuesResponse>('/api/navigation/issues', { signal });
}

export function fetchNetworkStatus(signal?: AbortSignal): Promise<NetworkStatus> {
  return apiRequest<NetworkStatus>('/api/network/status', { signal });
}

export function fetchUpdates(force = false, signal?: AbortSignal): Promise<UpdateStatus> {
  return apiRequest<UpdateStatus>(force ? '/api/updates/check' : '/api/updates', {
    method: force ? 'POST' : 'GET',
    body: force ? {} : undefined,
    signal,
  });
}

export function applyUpdate(): Promise<{ ok: boolean; message: string }> {
  return apiRequest<{ ok: boolean; message: string }>('/api/updates/apply', {
    method: 'POST',
    body: {},
  });
}

export function postAccessLogout(): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/access/logout', { method: 'POST', body: {} });
}

export function fetchLogins(signal?: AbortSignal): Promise<LoginsResponse> {
  return apiRequest<LoginsResponse>('/api/logins', { signal });
}

export function fetchRechargeSummary(signal?: AbortSignal): Promise<RechargeAccountsSummary> {
  return apiRequest<RechargeAccountsSummary>('/recharge/api/accounts', { signal });
}
