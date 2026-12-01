/**
 * DeferredSyncDispatcher —— 把"webhook 触发的一次同步"接到 CodeGraphService 上，
 * 并解决一个必须处理的场景：**构建期间又来一次推送**。
 *
 * CodeGraphService.sync() 在 pending/processing 时返回 busy 并直接丢弃请求。
 * 索引一个仓库可能几分钟，期间连续 push 很常见，直接丢弃会让索引停在旧 commit。
 * 这里做两件事：
 *   1. 合并：同一个 code_graph_id 已有等待中的补同步时，后续触发只回 deferred，不叠加；
 *   2. 补一次：等当前构建结束（onIdle）后重查状态，非 busy 才真正 sync（拉到的是最新 HEAD）。
 *
 * 进程重启会丢掉等待中的补同步 —— 下一次 push 或定时 auto-sync 会补上，可接受。
 */

import { createLogger } from "../logger.js";
import type { CodeGraphService } from "../store/code-graph-service.js";

const log = createLogger("webhook-sync");

/** 只依赖用到的三个方法，方便单测注入假实现。 */
export type WebhookSyncService = Pick<CodeGraphService, "sync" | "onIdle" | "getById">;

export interface WebhookSyncTarget {
  service_id: string;
  team_id: string;
  code_graph_id: string;
}

/** queued=已入队构建；deferred=当前在构建，已登记补同步；not_found=资产不存在。 */
export type WebhookSyncTriggerResult = "queued" | "deferred" | "not_found";

export interface DeferredSyncOptions {
  /** 当前构建结束但状态仍是 busy 时的重试间隔。默认 15s。 */
  retryDelayMs?: number;
  /** 单次补同步的最长等待时间。默认 30 分钟。 */
  maxWaitMs?: number;
}

const DEFAULT_RETRY_DELAY_MS = 15_000;
const DEFAULT_MAX_WAIT_MS = 30 * 60 * 1000;
/** 等 onIdle 的单次上限，避免构建卡死时永久挂起等待协程。 */
const IDLE_WAIT_TIMEOUT_MS = 10 * 60 * 1000;

export class DeferredSyncDispatcher {
  private readonly cgService: WebhookSyncService;
  private readonly retryDelayMs: number;
  private readonly maxWaitMs: number;
  /** 正在等待补同步的 code_graph_id（合并用）。 */
  private readonly waiting = new Set<string>();

  constructor(cgService: WebhookSyncService, opts: DeferredSyncOptions = {}) {
    this.cgService = cgService;
    this.retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.maxWaitMs = opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  }

  /** 等待中的补同步数量（观测用）。 */
  get pendingCount(): number {
    return this.waiting.size;
  }

  /**
   * 触发一次 webhook 同步。立即返回，不阻塞 HTTP 请求。
   * @param reason 写入审计日志的来源说明，如 `webhook:gitlab abc123`
   */
  trigger(target: WebhookSyncTarget, reason: string): WebhookSyncTriggerResult {
    const id = target.code_graph_id;
    if (this.waiting.has(id)) return "deferred";

    const result = this.cgService.sync(target.service_id, target.team_id, id, undefined, reason);
    if (result.kind === "ok") return "queued";
    if (result.kind === "not_found") return "not_found";

    // busy：登记合并标记，后台等当前构建结束后补一次
    this.waiting.add(id);
    void this.retryLoop(target, reason).finally(() => this.waiting.delete(id));
    return "deferred";
  }

  private async retryLoop(target: WebhookSyncTarget, reason: string): Promise<void> {
    const id = target.code_graph_id;
    const deadline = Date.now() + this.maxWaitMs;
    log.info(`[webhook-sync] ${id} busy, waiting for current build to finish`);

    while (Date.now() < deadline) {
      await this.waitIdle(id);

      const row = this.cgService.getById(target.service_id, id);
      if (!row) {
        log.info(`[webhook-sync] ${id} disappeared, stop waiting`);
        return;
      }

      if (row.status === "pending" || row.status === "processing") {
        await sleep(this.retryDelayMs);
        continue;
      }

      const result = this.cgService.sync(target.service_id, target.team_id, id, undefined, reason);
      if (result.kind === "ok") {
        log.info(`[webhook-sync] ${id} deferred resync queued`);
        return;
      }
      if (result.kind === "not_found") return;
      // 又被别的路径抢先置为 busy：退避后继续等
      await sleep(this.retryDelayMs);
    }

    log.warn(`[webhook-sync] ${id} deferred resync gave up after ${Math.round(this.maxWaitMs / 1000)}s`);
  }

  /** 等该资产的构建队列空闲，最多等 IDLE_WAIT_TIMEOUT_MS。 */
  private async waitIdle(codeGraphId: string): Promise<void> {
    await Promise.race([
      this.cgService.onIdle(codeGraphId),
      sleep(IDLE_WAIT_TIMEOUT_MS),
    ]);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    // 不要因为等待协程阻塞进程退出
    if (typeof t.unref === "function") t.unref();
  });
}
