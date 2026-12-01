/**
 * 路由表定义
 *
 * 使用 react-router 的 createBrowserRouter / RouterProvider。
 * ConsoleLayout 作为父路由，各页面作为子路由。
 *
 * 注意：已移除 skills、memory、task 路由（不再使用 skill、记忆、任务模块）。
 * 仅保留 wiki（文档）和 code（代码库）能力。
 */
import { createHashRouter, type RouteObject } from 'react-router-dom';
import { Navigate } from 'react-router-dom';
import { ConsoleLayout } from '@/layouts/ConsoleLayout';
import { WikiPage } from '@/pages/wiki/WikiPage';
import { CodePage } from '@/pages/code/CodePage';
import { MembersPage } from '@/pages/team/MembersPage';
import { ApiKeysPage } from '@/pages/team/ApiKeysPage';

export const routes: RouteObject[] = [
  {
    path: '/',
    element: <ConsoleLayout />,
    children: [
      { index: true, element: <WikiPage /> },
      { path: 'wiki', element: <WikiPage /> },
      { path: 'code', element: <CodePage /> },
      { path: 'team/members', element: <MembersPage /> },
      { path: 'team/agents', element: <Navigate to="/team/members" replace /> },
      { path: 'team/api-keys', element: <ApiKeysPage /> },
    ],
  },
];

/**
 * 使用 HashRouter — 保持与旧版 hash 路由兼容，
 * 避免刷新 404（静态部署不需要服务端 fallback 配置）。
 */
export const router = createHashRouter(routes);
