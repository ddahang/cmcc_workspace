import { CloudDownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Space, Typography } from 'antd';
import { useCallback, useState } from 'react';
import { fetchUpdates, applyUpdate } from '../../api/shell';
import type { UpdateStatus } from '../../api/types';

const { Paragraph, Text } = Typography;

export function usePlatformUpdates() {
  const [updates, setUpdates] = useState<UpdateStatus | null>(null);
  const [updatesBusy, setUpdatesBusy] = useState(false);
  const [updatesError, setUpdatesError] = useState('');

  const refreshUpdates = useCallback(async (force = false) => {
    setUpdatesBusy(true);
    setUpdatesError('');
    try {
      const data = await fetchUpdates(force);
      setUpdates(data);
    } catch (error) {
      setUpdatesError(error instanceof Error ? error.message : '无法读取更新信息。');
    } finally {
      setUpdatesBusy(false);
    }
  }, []);

  return {
    updates,
    updatesBusy,
    updatesError,
    refreshUpdates,
  };
}

export type PlatformUpdatesState = ReturnType<typeof usePlatformUpdates>;

export interface PlatformUpdatesTabProps {
  updatesState: PlatformUpdatesState;
}

export function PlatformUpdatesTab({ updatesState }: PlatformUpdatesTabProps) {
  const { updates, updatesBusy, updatesError, refreshUpdates } = updatesState;
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');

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

  return (
    <Flex vertical gap={12} style={{ maxWidth: 640 }}>
      <Flex align="center" justify="space-between" wrap gap={8}>
        <Text strong>
          {updates
            ? `当前 v${updates.current_version}${updates.release ? ` · 最新 v${updates.release.version}` : ''}`
            : '正在读取版本信息…'}
        </Text>
        <Button
          icon={<ReloadOutlined />}
          loading={updatesBusy || Boolean(updates?.checking)}
          onClick={() => void refreshUpdates(true)}
        >
          检查更新
        </Button>
      </Flex>

      {updatesError && <Alert type="error" showIcon title={updatesError} />}
      {applyError && <Alert type="error" showIcon title={applyError} />}
      {updates?.error && <Alert type="error" showIcon title={updates.error} />}
      {updates && !updates.error && (
        <Alert
          type={updates.available ? 'info' : 'success'}
          showIcon
          title={
            updates.checking
              ? '正在检查 GitHub 正式发布…'
              : updates.available && updates.release
                ? `发现新版本 v${updates.release.version}`
                : updates.release
                  ? '已是最新正式版本'
                  : '等待自动检查'
          }
        />
      )}

      {updates?.available && updates.release && (
        <>
          <Space wrap>
            {updates.recommended && updates.can_auto_update && (
              <Button
                type="primary"
                icon={<CloudDownloadOutlined />}
                loading={applying}
                onClick={() => void installUpdate()}
              >
                下载并安装更新
              </Button>
            )}
            {updates.recommended && !updates.can_auto_update && (
              <Button
                type="primary"
                icon={<CloudDownloadOutlined />}
                href={updates.recommended.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                下载推荐包 · {updates.recommended.name}
              </Button>
            )}
            <Button
              href={updates.release.url || updates.releases_url}
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub 发布页
            </Button>
          </Space>
          {updates.release.notes && (
            <Paragraph
              style={{
                whiteSpace: 'pre-wrap',
                padding: 12,
                borderRadius: 6,
                background: 'var(--theme-raised)',
                marginBottom: 0,
              }}
            >
              {updates.release.notes}
            </Paragraph>
          )}
        </>
      )}
    </Flex>
  );
}
