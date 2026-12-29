/**
 * CodeDetailView —— Code 资产详情视图（仓库信息 / 代码搜索 / 代码探索）。
 * 数据与回调来自 useCodeSources 返回对象；Markdown 用共享 AssetMarkdown（compact 密度）。
 */
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Copy, MetricsBoard, SearchBox, StatusTip, Text } from 'tea-component';
import { ArrowLeftIcon, CodeIcon, ForkIcon, RefreshIcon } from 'tea-icons-react';
import { AssetMarkdown } from '@/pages/ResourcePage/components/AssetMarkdown';
import { formatRepoName, formatShortTime } from './code-constants';
import { BranchSwitchModal } from './code-branch-modal';
import { CodeWebhookModal } from './code-webhook-modal';
import { statusLabel } from './code-ui';
import type { CodeSourcesStore } from './useCodeSources';

export function CodeDetailView({ store }: { store: CodeSourcesStore }) {
  const { t } = useTranslation();
  const {
    setSubView,
    selected,
    handleSync,
    openBranchModal,
    openWebhookModal,
    searchQuery,
    setSearchQuery,
    searching,
    searchResult,
    handleSearch,
    exploreQuery,
    setExploreQuery,
    exploring,
    exploreResult,
    handleExplore,
  } = store;

  if (!selected) return null;

  const selRepo = selected ? formatRepoName(selected.repo_name, selected.repo_url) : '';
  const selBranch = selected?.branch ?? '';
  // 构建中不可切换分支（服务端同样返回 409 busy）
  const busy = selected?.status === 'pending' || selected?.status === 'processing';
  // 每个仓库一个专属地址：面板与 KS 同源（nginx 把 /v3/ 代理到知识服务）
  const webhookUrl = `${window.location.origin}/v3/webhook/gitlab/${selected.code_graph_id}`;

  return (
    <div className="_codedetail-root">
      {/* 返回面包屑 */}
      <div className="_codedetail-breadcrumb">
        <Button type="link" onClick={() => setSubView('list')}>
          <span className="_codedetail-inline-icon">
            <ArrowLeftIcon size={12} /> {t('code.detail.breadcrumb')}
          </span>
        </Button>
        <span className="_codedetail-breadcrumb-sep">/</span>
        <span className="_codedetail-breadcrumb-current _codedetail-mono">{selRepo}</span>
      </div>

      {/* 头部 */}
      <Card>
        <Card.Body className="_codedetail-header-body">
          <div className="_codedetail-header-row">
            <div className="_codedetail-header-left">
              <CodeIcon size={20} />
              <span className="_codedetail-title" title={selRepo}>
                {selRepo}
              </span>
              {selected && statusLabel(t, selected.status)}
            </div>
            <div className="_codedetail-header-actions">
              <Button
                disabled={busy}
                tooltip={busy ? t('code.notify.branchBusy') : undefined}
                onClick={() => openBranchModal(selected.code_graph_id)}
              >
                <span className="_codedetail-inline-icon">
                  <ForkIcon size={14} />
                  {t('code.action.switchBranch')}
                </span>
              </Button>
              <Button type="primary" onClick={() => handleSync(selected.code_graph_id)}>
                <span className="_codedetail-inline-icon">
                  <RefreshIcon size={14} />
                  {t('code.action.sync')}
                </span>
              </Button>
            </div>
          </div>
          <div className="_detail-meta-row">
            <span>{t('code.detail.branch', { branch: selBranch })}</span>
            {selected?.commit_hash && (
              <>
                <span className="_detail-meta-sep">·</span>
                <span className="_codedetail-mono">@ {selected.commit_hash}</span>
              </>
            )}
            {selected?.last_sync_at && (
              <>
                <span className="_detail-meta-sep">·</span>
                <span>{new Date(selected.last_sync_at).toLocaleString()}</span>
              </>
            )}
          </div>
        </Card.Body>
      </Card>

      {selected?.sync_error && (
        <Alert type="error" className="_codedetail-error">
          {selected.sync_error}
        </Alert>
      )}

      {/* 统计 */}
      {selected?.stats && (
        <div className="_codedetail-stats">
          <MetricsBoard
            title={t('code.detail.files')}
            value={selected.stats.files?.toLocaleString() ?? '-'}
          />
          <MetricsBoard
            title={t('code.detail.nodes')}
            value={selected.stats.nodes?.toLocaleString() ?? '-'}
          />
          <MetricsBoard
            title={t('code.detail.edges')}
            value={selected.stats.edges?.toLocaleString() ?? '-'}
          />
        </div>
      )}

      {/* 仓库信息 */}
      {selected && (
        <Card>
          <Card.Body title={t('code.detail.repoInfo')}>
            <div className="_codedetail-info-grid">
              <Text theme="label">Code Graph ID</Text>
              <Text className="_codedetail-mono">{selected.code_graph_id}</Text>
              <Text theme="label">{t('code.register.gitUrl')}</Text>
              <Text className="_codedetail-mono">{selected.repo_url || '—'}</Text>
              <Text theme="label">{t('code.register.description')}</Text>
              <Text>{selected.description || '—'}</Text>
              <Text theme="label">{t('code.detail.lastCommit')}</Text>
              {selected.last_commit ? (
                <div className="_codedetail-commit-cell">
                  <Text className="_codedetail-commit-msg">{selected.last_commit.message || '—'}</Text>
                  <Text className="_codedetail-commit-meta">
                    {selected.last_commit.sha.slice(0, 12)} · {selected.last_commit.author || '—'} ·{' '}
                    {formatShortTime(selected.last_commit.committed_at)}
                  </Text>
                </div>
              ) : (
                <Text className="_codedetail-commit-meta">—</Text>
              )}
              <Text theme="label">{t('code.detail.lastSync')}</Text>
              <Text>
                {selected.last_sync_at ? new Date(selected.last_sync_at).toLocaleString() : '—'}
              </Text>
              <Text theme="label">{t('code.webhook.urlLabel')}</Text>
              <div className="_codedetail-webhook-cell">
                <Text className="_codedetail-mono">{webhookUrl}</Text>
                <Copy text={webhookUrl}>
                  <Button>{t('common.copy')}</Button>
                </Copy>
              </div>
              <Text theme="label">{t('code.webhook.tokenLabel')}</Text>
              <div className="_codedetail-webhook-cell">
                <Text>{selected.webhook_secret_set ? t('code.webhook.statusSet') : t('code.webhook.statusUnset')}</Text>
                <Button type="link" onClick={openWebhookModal}>
                  {selected.webhook_secret_set ? t('code.webhook.change') : t('code.webhook.set')}
                </Button>
              </div>
            </div>
            <Text theme="label" parent="div" className="_codedetail-hint _codedetail-webhook-hint">
              {t('code.webhook.hint')}
            </Text>
          </Card.Body>
        </Card>
      )}

      {/* 代码搜索 */}
      <Card>
        <Card.Body title={t('code.detail.search')}>
          <Text theme="label" parent="div" className="_codedetail-hint">
            {t('code.detail.search.hint')}
          </Text>
          <div className="_codedetail-search-row">
            <SearchBox
              size="full"
              value={searchQuery}
              onChange={(v) => setSearchQuery(v)}
              onSearch={() => void handleSearch()}
              placeholder={t('code.detail.search.placeholder')}
            />
          </div>
          {searching && <StatusTip status="loading" />}
          {!searching && searchResult && (
            <div className="_codedetail-result-box">
              <AssetMarkdown content={searchResult} compact />
            </div>
          )}
        </Card.Body>
      </Card>

      {/* 代码探索 */}
      <Card>
        <Card.Body title={t('code.detail.explore')}>
          <Text theme="label" parent="div" className="_codedetail-hint">
            {t('code.detail.explore.hint')}
          </Text>
          <div className="_codedetail-search-row">
            <SearchBox
              size="full"
              value={exploreQuery}
              onChange={(v) => setExploreQuery(v)}
              onSearch={() => void handleExplore()}
              placeholder={t('code.detail.explore.placeholder')}
            />
          </div>
          {exploring && <StatusTip status="loading" />}
          {!exploring && exploreResult && (
            <div className="_codedetail-result-box">
              <AssetMarkdown content={exploreResult} compact />
            </div>
          )}
        </Card.Body>
      </Card>

      {/* 切换分支（详情页入口） */}
      <BranchSwitchModal store={store} />
      <CodeWebhookModal store={store} />
    </div>
  );
}
