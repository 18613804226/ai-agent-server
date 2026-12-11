import { Global, Module } from '@nestjs/common';
import {
  AgentOrchestrator,
  SimpleLock,
  type OrchestratorEngine,
} from '@repo/agent-orchestrator';
import { LangGraphOrchestrator } from '@repo/agent-orchestrator-langgraph';
import { ModelClients, createDefaultModelClients } from './model-clients.js';
import {
  createLangGraphOrchestrator,
  createOrchestrator,
} from './orchestrator.factory.js';
import { RunStateService } from '../agents/run-state.service.js';

const SHARED_ZHIPU_LOCK = new SimpleLock();

/**
 * 全局模块：提供全进程唯一的 ModelClients + 共享智谱并发锁 + 双引擎编排器。
 *
 * 必须全局并共享同一把智谱并发锁，否则免费层「限 1 并发」的约束会被绕过。
 */
@Global()
@Module({
  providers: [
    { provide: ModelClients, useFactory: createDefaultModelClients },
    {
      provide: AgentOrchestrator,
      useFactory: (clients: ModelClients) =>
        createOrchestrator(clients, SHARED_ZHIPU_LOCK),
      inject: [ModelClients],
    },
    {
      provide: LangGraphOrchestrator,
      useFactory: (
        clients: ModelClients,
        defaultOrch: OrchestratorEngine,
      ) =>
        defaultOrch instanceof LangGraphOrchestrator
          ? defaultOrch
          : createLangGraphOrchestrator(clients, SHARED_ZHIPU_LOCK),
      inject: [ModelClients, AgentOrchestrator],
    },
    RunStateService,
  ],
  exports: [
    ModelClients,
    AgentOrchestrator,
    LangGraphOrchestrator,
    RunStateService,
  ],
})
export class AgentModule {}
