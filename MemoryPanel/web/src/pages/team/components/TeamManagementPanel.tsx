/**
 * TeamManagementPanel — 团队管理（成员）。
 *
 * 承担「Team + 成员」管理：
 *   - 顶部是当前 team 概览 + team 级操作（新建 Team）
 *   - 中部是当前 team 的成员管理：按 user_id 添加 / 删除成员
 *
 * 数据存储（后端持久化）：
 *   - team/members 均走 @/lib/teamApi；
 *   - 写操作成功后统一调用 invalidateBackendCache()，驱动 useTeams 重新拉取。
 *
 * 已知限制（如实反映后端当前能力，不做假 UI）：
 *   - Team 删除接口后端尚未稳定支持，本面板暂不提供。
 */

import { useState } from 'react';
import { Button } from 'tea-component';
import { useTranslation } from 'react-i18next';
import { UsergroupIcon, AddIcon } from 'tea-icons-react';
import { useTeams, isTeamAdmin, invalidateBackendCache } from '@/services';
import { teamsApi } from '@/lib/teamApi';
import { tea } from '@/lib/tea-bridge';
import { getErrorMessage } from '@/lib/error-message';
import './team-management-panel.css';

import { TeamHeaderCard } from './TeamHeaderCard';
import { MemberSection, AddMemberDialog, CreatedUserKeyModal } from './MemberSection';
import CreateTeamDialog from './CreateTeamDialog';

function errMsg(e: unknown): string {
  return getErrorMessage(e);
}

// =================== Component ===================

export default function TeamManagementPanel({
  currentUser,
  isAdmin,
}: {
  currentUser: string;
  instanceId: string;
  isAdmin: boolean;
}) {
  const { activeTeam, loading: teamsLoading } = useTeams();
  const { t } = useTranslation();

  const [showCreateTeam, setShowCreateTeam] = useState(false);
  const [showAddMember, setShowAddMember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [createdUserKeyInfo, setCreatedUserKeyInfo] = useState<{
    username: string;
    userId: string;
    keyValue: string;
  } | null>(null);

  async function handleCreateTeam(input: { name: string; description: string }) {
    setBusy(true);
    try {
      await teamsApi.create(input);
      invalidateBackendCache();
    } catch (err) {
      tea.notify.error(errMsg(err));
      setBusy(false);
      return;
    }
    setBusy(false);
    setShowCreateTeam(false);
  }

  return (
    <div className="_memory-team-mgmt">
      {/* === Header: 当前 team 概览 + ops ===
        切 team 的入口只在左上角全局 TeamSwitcher（App.tsx），这里不再提供
        平铺 chips 的切换入口，避免跟全局切换器形成两个语义重叠的控件。
        本卡片只承担三件事：
          1. 告诉用户「我现在操作的是哪个 team」（name + team_id + 成员数 + 描述）
          2. 提供 team 级的操作（+ 新建 Team）
          3. 当尚未选 team 时，给出引导 */}
      {teamsLoading ? (
        <div className="_memory-panel-card">
          <div className="_memory-team-header-row">
            <div className="_memory-team-header-info">
              <div className="_memory-team-header-avatar" style={{ opacity: 0.3 }}>
                …
              </div>
              <div className="_memory-team-header-meta">
                <div className="_memory-team-header-meta-row">
                  <span
                    className="_memory-team-header-name"
                    style={{ color: 'var(--muted-foreground)' }}
                  >
                    {t('team.loading')}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : activeTeam ? (
        <TeamHeaderCard
          team={activeTeam}
          ops={
            <>
              {isAdmin && (
                <Button onClick={() => setShowCreateTeam(true)} title={t('team.createTeam')}>
                  <AddIcon size={14} /> {t('team.createTeam')}
                </Button>
              )}
              {(isTeamAdmin(activeTeam, currentUser) || isAdmin) && (
                <Button
                  onClick={() =>
                    tea.notify.warning(t('team.deleteTeam.notify'))
                  }
                  title={t('team.deleteTeam.tooltip')}
                >
                  {t('team.deleteTeam')}
                </Button>
              )}
            </>
          }
        />
      ) : (
        <div className="_memory-panel-card">
          <div className="_memory-team-header-row">
            <div className="_memory-team-header-empty-hint">
              {t('team.empty.hint')}
            </div>
          </div>
        </div>
      )}

      {teamsLoading ? (
        <div
          className="_memory-panel-card"
          style={{ padding: '2rem', textAlign: 'center', color: 'var(--muted-foreground)' }}
        >
          {t('team.loading')}
        </div>
      ) : !activeTeam ? (
        <EmptyTeamState
          onCreateTeam={isAdmin ? () => setShowCreateTeam(true) : undefined}
        />
      ) : (
        <MemberSection
          team={activeTeam}
          currentUser={currentUser}
          onAdd={() => setShowAddMember(true)}
          isAdmin={isAdmin}
        />
      )}

      {/* Modals */}
      {showCreateTeam && (
        <CreateTeamDialog
          onClose={() => setShowCreateTeam(false)}
          onCreate={handleCreateTeam}
          busy={busy}
        />
      )}
      {showAddMember && activeTeam && (
        <AddMemberDialog
          team={activeTeam}
          onClose={() => setShowAddMember(false)}
          onCreatedUser={setCreatedUserKeyInfo}
          currentUser={currentUser}
          isAdmin={isAdmin}
        />
      )}
      {createdUserKeyInfo && (
        <CreatedUserKeyModal
          info={createdUserKeyInfo}
          onClose={() => setCreatedUserKeyInfo(null)}
        />
      )}
    </div>
  );
}

// =================== Empty state ===================

/**
 * 空态引导。
 *
 * 历史行为：任何已登录用户都能创建自己的第一个 team（team/create 无 admin 限制，
 * 创建者自动成为 owner），所以这里曾不区分 admin / 非 admin。
 *
 * 现行行为：前端暂时屏蔽普通用户创建 team 的入口，
 * 仅 admin 可见创建 CTA；普通用户只看到"联系管理员"提示。
 * 后端 team/create 本身仍无角色限制，此屏蔽仅在前端实现。
 */
function EmptyTeamState({ onCreateTeam }: { onCreateTeam?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="_memory-empty-team">
      <UsergroupIcon size={32} className="_memory-empty-team-icon" />
      <div className="_memory-empty-team-title">{t('team.emptyTeam.title')}</div>
      <div className="_memory-empty-team-desc">
        {onCreateTeam ? t('team.emptyTeam.desc') : t('team.emptyTeam.contactAdmin')}
      </div>
      {onCreateTeam && (
        <Button type="primary" onClick={onCreateTeam} className="_memory-empty-team-cta">
          <AddIcon size={14} /> {t('team.emptyTeam.cta')}
        </Button>
      )}
    </div>
  );
}
