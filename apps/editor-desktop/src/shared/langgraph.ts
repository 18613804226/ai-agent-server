export type AgentEngine = 'custom' | 'langgraph';

export interface GraphCheckpointSummary {
  checkpointId: string;
  threadId: string;
  parentCheckpointId?: string;
  step: number;
  node: string;
  nextNodes: string[];
  summary: string;
  messageCount: number;
  round: number;
  createdAt?: string;
}
