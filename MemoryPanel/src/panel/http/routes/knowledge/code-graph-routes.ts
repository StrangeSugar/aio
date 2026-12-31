/**
 * /api/v1/knowledge/code-graph/* —— Panel Code-Graph 业务路由（stateless，MCP 接入版）。
 *
 * 实现冻结契约 docs/api/knowledge-panel-api.md §2.0 Code 最小端点集，透传
 * HttpKnowledgeClient → KS /v3/code-graph/*。查询端点（search/explore）统一
 * 返回 KS 的 { text, isError } 文本块。
 *
 * 注意：已移除对 MemoryProxy 的依赖，不再通过 proxy 转发。
 */
import type { Hono } from 'hono';
import { validatePanelMetaHeaders } from '../../middleware/validate-panel-headers.js';
import { respondControlError } from '../../envelope.js';
import type { PanelDeps } from '../../../panel-deps.js';
import { respondEnvelope } from '../../envelope.js';
import {
  buildCtx,
  readJson,
  str,
  strArray,
  okEnvelope,
  requireTeamMember,
  requireCaller,
  requireKnowledgeRead,
  runKs,
  ASSET_TYPE_CODE_GRAPH,
} from './common.js';

export function registerKnowledgeCodeGraphRoutes(api: Hono, deps: PanelDeps): void {
  const mw = validatePanelMetaHeaders(deps);

  // C2 list — @deprecated 面板 UI 已改用 team-assets / my-assets
  api.post('/knowledge/code-graph/list', mw, async (c) => {
    const ctx = buildCtx(c);
    const body = await readJson(c);
    const teamId = str(body, 'team_id');
    if (!teamId) return respondControlError(c, 400, 'MISSING_TEAM_ID');
    const gate = await requireTeamMember(deps, c, ctx, teamId);
    if ('error' in gate) return gate.error;
    const kc = deps.knowledgeClientFactory(ctx.instanceId);
    const opts = {
      status: str(body, 'status') ?? undefined,
      limit: typeof body.limit === 'number' ? body.limit : undefined,
      offset: typeof body.offset === 'number' ? body.offset : undefined,
    };
    return runKs(c, () => kc.codeGraphList(teamId, opts));
  });

  // 跨团队全量已注册仓库（注册页 Git URL 输入 + 建议用）：仅要求有效登录用户，不校验团队归属。
  api.post('/knowledge/code-graph/list-all', mw, async (c) => {
    const ctx = buildCtx(c);
    const gate = await requireCaller(deps, c, ctx);
    if ('error' in gate) return gate.error;
    const kc = deps.knowledgeClientFactory(ctx.instanceId);
    return runKs(c, () => kc.codeGraphListAll());
  });

  // C1 create — team 门控；KS create 后自动 build
  api.post('/knowledge/code-graph/create', mw, async (c) => {
    const ctx = buildCtx(c);
    const body = await readJson(c);
    const teamId = str(body, 'team_id');
    const repoUrl = str(body, 'repo_url');
    if (!teamId) return respondControlError(c, 400, 'MISSING_TEAM_ID');
    if (!repoUrl) return respondControlError(c, 400, 'MISSING_REPO_URL');
    const gate = await requireTeamMember(deps, c, ctx, teamId);
    if ('error' in gate) return gate.error;
    const branch = str(body, 'branch') ?? undefined;
    const repoName = str(body, 'repo_name') ?? undefined;
    const username = str(body, 'username') ?? undefined;
    const password = str(body, 'password') ?? undefined;
    const description = str(body, 'description') ?? undefined;
    if (description && description.length > 500) {
      return respondControlError(c, 400, 'DESCRIPTION_TOO_LONG');
    }
    const kc = deps.knowledgeClientFactory(ctx.instanceId);
    try {
      const detail = await kc.codeGraphCreate(teamId, repoUrl, branch, gate.userId, repoName, username, password, description);
      // 注意：不再通过 MemoryProxy 登记 meta_asset，KS 侧直接管理
      return respondEnvelope(c, okEnvelope(c, detail));
    } catch (err) {
      return runKs(c, () => Promise.reject(err));
    }
  });

  // C3b register-meta — code ready 后登记（MCP 版不再需要，保留兼容返回）
  api.post('/knowledge/code-graph/register-meta', mw, async (c) => {
    const ctx = buildCtx(c);
    const body = await readJson(c);
    const teamId = str(body, 'team_id');
    const cgId = str(body, 'code_graph_id');
    if (!teamId) return respondControlError(c, 400, 'MISSING_TEAM_ID');
    if (!cgId) return respondControlError(c, 400, 'MISSING_CODE_GRAPH_ID');
    const gate = await requireTeamMember(deps, c, ctx, teamId);
    if ('error' in gate) return gate.error;
    const readGate = await requireKnowledgeRead(deps, c, ctx, cgId, { allowInFlightCodeOwner: true });
    if ('error' in readGate) return readGate.error;
    // MCP 版不再通过 MemoryProxy 登记 meta_asset，KS 侧直接管理
    return respondEnvelope(c, okEnvelope(c, { registered: true, code_graph_id: cgId }));
  });

  // C3 get — id-only（构建中无 meta 时 owner 可读）
  api.post('/knowledge/code-graph/get', mw, async (c) => {
    const ctx = buildCtx(c);
    const body = await readJson(c);
    const cgId = str(body, 'code_graph_id');
    if (!cgId) return respondControlError(c, 400, 'MISSING_CODE_GRAPH_ID');
    const gate = await requireKnowledgeRead(deps, c, ctx, cgId, { allowInFlightCodeOwner: true });
    if ('error' in gate) return gate.error;
    const kc = deps.knowledgeClientFactory(ctx.instanceId);
    return runKs(c, () => kc.codeGraphGet(cgId));
  });

  // C4 sync — id-only
  api.post('/knowledge/code-graph/sync', mw, async (c) => {
    const ctx = buildCtx(c);
    const body = await readJson(c);
    const cgId = str(body, 'code_graph_id');
    if (!cgId) return respondControlError(c, 400, 'MISSING_CODE_GRAPH_ID');
    const gate = await requireKnowledgeRead(deps, c, ctx, cgId, { action: 'write', allowInFlightCodeOwner: true });
    if ('error' in gate) return gate.error;
    const kc = deps.knowledgeClientFactory(ctx.instanceId);
    return runKs(c, () => kc.codeGraphSync(cgId));
  });

  // C4b update-branch — id-only：同一 code_graph_id 改 branch 并异步全量重建。
  // KS 的 409（busy / branch_exists）经 CoreUpstreamError → runKs 原样透出。
  api.post('/knowledge/code-graph/update-branch', mw, async (c) => {
    const ctx = buildCtx(c);
    const body = await readJson(c);
    const cgId = str(body, 'code_graph_id');
    if (!cgId) return respondControlError(c, 400, 'MISSING_CODE_GRAPH_ID');
    const branch = str(body, 'branch')?.trim();
    if (!branch) return respondControlError(c, 400, 'MISSING_BRANCH');
    const gate = await requireKnowledgeRead(deps, c, ctx, cgId, {
      action: 'write',
      allowInFlightCodeOwner: true,
    });
    if ('error' in gate) return gate.error;
    const kc = deps.knowledgeClientFactory(ctx.instanceId);
    return runKs(c, () => kc.codeGraphUpdateBranch(cgId, branch, gate.userId));
  });

  // C4b2 update-meta — 修改仓库元信息（当前仅仓库说明 description；空串 = 清空）。
  api.post('/knowledge/code-graph/update-meta', mw, async (c) => {
    const ctx = buildCtx(c);
    const body = await readJson(c);
    const cgId = str(body, 'code_graph_id');
    if (!cgId) return respondControlError(c, 400, 'MISSING_CODE_GRAPH_ID');

    const rawDescription = body.description;
    if (rawDescription === undefined) {
      return respondControlError(c, 400, 'MISSING_DESCRIPTION');
    }
    if (rawDescription !== null && typeof rawDescription !== 'string') {
      return respondControlError(c, 400, 'INVALID_DESCRIPTION');
    }
    const description = typeof rawDescription === 'string' ? rawDescription.trim() : '';
    if (description.length > 500) {
      return respondControlError(c, 400, 'DESCRIPTION_TOO_LONG');
    }

    const gate = await requireKnowledgeRead(deps, c, ctx, cgId, {
      action: 'write',
      allowInFlightCodeOwner: true,
    });
    if ('error' in gate) return gate.error;
    const kc = deps.knowledgeClientFactory(ctx.instanceId);
    return runKs(c, () => kc.codeGraphUpdateMeta(cgId, { description: description || null }));
  });

  // C5 delete — 删 KS 侧资源（不再通过 MemoryProxy 级联删除）
  api.post('/knowledge/code-graph/delete', mw, async (c) => {
    const ctx = buildCtx(c);
    const body = await readJson(c);
    const cgIds = strArray(body, 'code_graph_ids');
    if (cgIds.length === 0) return respondControlError(c, 400, 'MISSING_CODE_GRAPH_ID');
    for (const cgId of cgIds) {
      const gate = await requireKnowledgeRead(deps, c, ctx, cgId, {
        action: 'write',
        allowInFlightCodeOwner: true,
      });
      if ('error' in gate) return gate.error;
    }
    const kc = deps.knowledgeClientFactory(ctx.instanceId);
    return runKs(c, async () => {
      return await kc.codeGraphDelete(cgIds);
    });
  });

  // C7 search — id-only
  api.post('/knowledge/code-graph/search', mw, async (c) => {
    const ctx = buildCtx(c);
    const body = await readJson(c);
    const cgId = str(body, 'code_graph_id');
    const query = str(body, 'query');
    if (!cgId) return respondControlError(c, 400, 'MISSING_CODE_GRAPH_ID');
    if (!query) return respondControlError(c, 400, 'MISSING_QUERY');
    const gate = await requireKnowledgeRead(deps, c, ctx, cgId);
    if ('error' in gate) return gate.error;
    const params: Record<string, unknown> = { query };
    if (str(body, 'kind')) params.kind = str(body, 'kind');
    if (typeof body.limit === 'number') params.limit = body.limit;
    const kc = deps.knowledgeClientFactory(ctx.instanceId);
    return runKs(c, () => kc.codeGraphQuery(cgId, 'search', params));
  });

  // C8 explore — id-only
  api.post('/knowledge/code-graph/explore', mw, async (c) => {
    const ctx = buildCtx(c);
    const body = await readJson(c);
    const cgId = str(body, 'code_graph_id');
    const query = str(body, 'query');
    if (!cgId) return respondControlError(c, 400, 'MISSING_CODE_GRAPH_ID');
    if (!query) return respondControlError(c, 400, 'MISSING_QUERY');
    const gate = await requireKnowledgeRead(deps, c, ctx, cgId);
    if ('error' in gate) return gate.error;
    const params: Record<string, unknown> = { query };
    if (typeof body.maxFiles === 'number') params.maxFiles = body.maxFiles;
    const kc = deps.knowledgeClientFactory(ctx.instanceId);
    return runKs(c, () => kc.codeGraphQuery(cgId, 'explore', params));
  });
}
