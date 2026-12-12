import { CloudDownloadOutlined, ReloadOutlined, TagOutlined } from '@ant-design/icons';
import { Alert, Badge, Button, Flex, Modal, Space, Typography } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { applyUpdate, fetchUpdates } from '../api/shell';
import type { UpdateStatus } from '../api/types';
import { safeStorageGet, safeStorageSet } from '../core/storage';

const { Paragraph, Text } = Typography;
const DISMISS_KEY = 'workspace-update-dismissed';
const STATUS_CACHE_KEY = 'workspace-update-status-cache';

function readCachedStatus(): UpdateStatus | null {
  const raw = safeStorageGet('session', STATUS_CACHE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UpdateStatus;
  } catch {
    return null;
  }
}

function writeCachedStatus(value: UpdateStatus): void {
  safeStorageSet('session', STATUS_CACHE_KEY, JSON.stringify(value));
}

const PLATFORM_GUIDE: Record<string, string> = {
  windows: '下载新版后，先从托盘退出旧客户端，再运行新版。账号和任务会保留。',
  android: '下载新版 APK 后覆盖安装，无需卸载，保留本机账号和任务。',
  source: '当前运行源码服务。下载新版源码后更新程序文件，保留本地数据目录。',
};

const ASSET_LABEL: Record<string, string> = {
  windows: 'Windows EXE',
  android: 'Android APK',
  source: '源代码 ZIP',
};

export function UpdateNotifier() {
  const [status, setStatus] = useState<UpdateStatus | null>(() => readCachedStatus());
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [dismissedVersion, setDismissedVersion] = useState(
    () => safeStorageGet('local', DISMISS_KEY) ?? '',
  );
  const timerRef = useRef<number | null>(null);
  const loadingRef = useRef(false);
  const modalOpenRef = useRef(false);
  modalOpenRef.current = modalOpen;

  const mountedRef = useRef(true);

  const scheduleNext = useCallback(
    (delay: number, runner: () => void) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(runner, delay);
    },
    [],
  );

  const load = useCallback(async (force = false) => {
    if (loadingRef.current || !mountedRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    let nextChecking = false;
    try {
      const result = await fetchUpdates(force);
      if (!mountedRef.current) return;
      setStatus(result);
      writeCachedStatus(result);
      setErrorText(result.error);
      setCooldown(result.retry_after);
      nextChecking = result.checking;
    } catch (error) {
      if (mountedRef.current) {
        setErrorText(error instanceof Error ? error.message : '无法读取更新信息');
      }
    } finally {
      loadingRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
        const tick = () => {
          if (!mountedRef.current) return;
          if (!document.hidden || modalOpenRef.current) {
            void load(false);
          } else {
            scheduleNext(60000, tick);
          }
        };
        scheduleNext(nextChecking ? 1000 : 60000, tick);
      }
    }
  }, [scheduleNext]);

  useEffect(() => {
    mountedRef.current = true;
    void load(false);
    const onVisible = () => {
      if (!document.hidden && !loadingRef.current) {
        void load(false);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', onVisible);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [load]);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const id = window.setTimeout(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [cooldown]);

  const openDetails = () => {
    if (status?.available && status.release) {
      safeStorageSet('local', DISMISS_KEY, status.release.version);
      setDismissedVersion(status.release.version);
    }
    setModalOpen(true);
  };

  const dismissNotice = () => {
    if (status?.release) {
      safeStorageSet('local', DISMISS_KEY, status.release.version);
      setDismissedVersion(status.release.version);
    }
  };

  const installUpdate = async () => {
    setApplying(true);
    setApplyError('');
    try {
      await applyUpdate();
    } catch (error) {
      setApplyError(error instanceof Error ? error.message : '自动更新失败。');
      setApplying(false);
    }
  };

  const release = status?.release ?? null;
  const showBanner = Boolean(
    status?.available && release && dismissedVersion !== release.version && !modalOpen,
  );
  const checkedText = status?.checked_at
    ? ` · 上次检查 ${new Date(status.checked_at * 1000).toLocaleString('zh-CN', { hour12: false })}`
    : '';
  const summaryText = status?.checking
    ? '正在检查 GitHub 正式发布…'
    : errorText ||
      (status?.available && release
        ? `发现新版本 v${release.version}`
        : release
          ? '已是最新正式版本'
          : status?.checked_at
            ? '暂未发布正式版本'
            : '等待自动检查');

  return (
    <>
      <Badge dot={Boolean(status?.available)} offset={[-2, 2]}>
        <Button
          size="small"
          icon={<TagOutlined />}
          onClick={openDetails}
          aria-label={
            status?.available && release
              ? `发现新版 v${release.version}`
              : `版本信息 v${status?.current_version ?? ''}`
          }
          className="tabular-nums"
          style={{ minWidth: 74 }}
        >
          {status ? `v${status.current_version}` : '版本'}
        </Button>
      </Badge>

      {showBanner && release && (
        <div
          style={{
            position: 'fixed',
            right: 20,
            bottom: 20,
            zIndex: 1000,
            maxWidth: 360,
          }}
        >
          <Alert
            type="info"
            showIcon
            closable={{ onClose: dismissNotice }}
            title={`发现新版本 v${release.version}`}
            description="新版本已发布，可查看更新内容并下载安装。"
            action={
              <Button size="small" type="primary" onClick={openDetails}>
                查看更新
              </Button>
            }
          />
        </div>
      )}

      <Modal
        title="版本与更新"
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        destroyOnHidden
        focusable={{ trap: true, focusTriggerAfterClose: true }}
        footer={
          <Flex justify="space-between" align="center" wrap gap={8}>
            <Button
              icon={<ReloadOutlined />}
              loading={loading || Boolean(status?.checking)}
              disabled={loading || Boolean(status?.checking) || cooldown > 0}
              onClick={() => void load(true)}
            >
              {status?.checking
                ? '正在检查…'
                : cooldown > 0
                  ? `检查更新（${cooldown} 秒）`
                  : '检查更新'}
            </Button>
            <Space>
              <Button
                href={release?.url || status?.releases_url || 'https://github.com/ddahang/cmcc_workspace/releases'}
                target="_blank"
                rel="noopener noreferrer"
              >
                GitHub 发布页
              </Button>
              <Button type="primary" onClick={() => setModalOpen(false)}>
                关闭
              </Button>
            </Space>
          </Flex>
        }
      >
        <Flex vertical gap={12}>
          <Text strong className="tabular-nums">
            {status
              ? `当前 v${status.current_version}${release ? ` · 最新 v${release.version}` : ''}`
              : '正在读取版本信息…'}
          </Text>
          <Alert
            type={errorText ? 'error' : status?.available ? 'success' : 'info'}
            showIcon
            title={`${summaryText}${checkedText}`}
          />
          {applyError && <Alert type="error" showIcon title={applyError} />}
          {status?.available && (
            <>
              <Paragraph type="secondary" style={{ marginBottom: 0 }}>
                {status.platform === 'windows' && status.can_auto_update
                  ? '点击“下载并安装更新”后会自动下载、校验并重启客户端；账号和任务会保留。'
                  : PLATFORM_GUIDE[status.platform] ?? PLATFORM_GUIDE.source}
              </Paragraph>
              <Flex wrap gap={8}>
                {status.recommended && status.can_auto_update && (
                  <Button
                    type="primary"
                    icon={<CloudDownloadOutlined />}
                    loading={applying}
                    onClick={() => void installUpdate()}
                  >
                    下载并安装更新
                  </Button>
                )}
                {status.recommended && !status.can_auto_update && (
                  <Button
                    type="primary"
                    icon={<CloudDownloadOutlined />}
                    href={status.recommended.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    下载更新 · {ASSET_LABEL[status.recommended.platform] ?? status.recommended.name}
                  </Button>
                )}
                {release?.assets
                  .filter((asset) => asset.url !== status.recommended?.url)
                  .map((asset) => (
                    <Button
                      key={asset.url}
                      href={asset.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {asset.name}
                    </Button>
                  ))}
              </Flex>
            </>
          )}
          {release?.notes && (
            <pre
              style={{
                margin: 0,
                maxHeight: 240,
                overflow: 'auto',
                padding: 12,
                borderRadius: 6,
                background: 'var(--theme-raised)',
                whiteSpace: 'pre-wrap',
                fontSize: 12,
                lineHeight: 1.6,
              }}
            >
              {release.notes}
            </pre>
          )}
        </Flex>
      </Modal>
    </>
  );
}
