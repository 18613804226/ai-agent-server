import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { RunnableConfig } from '@langchain/core/runnables';
import {
  MemorySaver,
  type Checkpoint,
  type CheckpointMetadata,
  type PendingWrite,
} from '@langchain/langgraph-checkpoint';

interface SerializedStorageFile {
  version: 1;
  storage: Record<
    string,
    Record<string, Record<string, [string, string, string | undefined]>>
  >;
  writes: Record<
    string,
    Record<string, [string, string, string, string?]>
  >;
}

function toB64(buf: Uint8Array): string {
  return Buffer.from(buf).toString('base64');
}

function fromB64(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/**
 * 基于本地 JSON 文件的 LangGraph 持久化 Checkpointer（零额外原生依赖）。
 * 继承 MemorySaver 语义并在每次 put / putWrites / deleteThread 后原子落盘，
 * 支持进程重启后通过 thread_id + checkpoint_id 查看历史与时间旅行分叉重跑。
 */
export class FileCheckpointSaver extends MemorySaver {
  private readonly filePath: string;
  private readonly maxCheckpointsPerThread: number;

  constructor(filePath: string, opts?: { maxCheckpointsPerThread?: number }) {
    super();
    this.filePath = filePath;
    this.maxCheckpointsPerThread = opts?.maxCheckpointsPerThread ?? 80;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(
        readFileSync(this.filePath, 'utf8'),
      ) as Partial<SerializedStorageFile>;
      if (raw?.storage && typeof raw.storage === 'object') {
        for (const [threadId, nsMap] of Object.entries(raw.storage)) {
          if (!nsMap || typeof nsMap !== 'object') continue;
          this.storage[threadId] = Object.create(null);
          for (const [ns, cpMap] of Object.entries(nsMap)) {
            if (!cpMap || typeof cpMap !== 'object') continue;
            this.storage[threadId][ns] = Object.create(null);
            for (const [cpId, tuple] of Object.entries(cpMap)) {
              if (!Array.isArray(tuple) || tuple.length < 2) continue;
              this.storage[threadId][ns][cpId] = [
                fromB64(tuple[0]),
                fromB64(tuple[1]),
                tuple[2],
              ];
            }
          }
        }
      }
      if (raw?.writes && typeof raw.writes === 'object') {
        for (const [outerKey, innerMap] of Object.entries(raw.writes)) {
          if (!innerMap || typeof innerMap !== 'object') continue;
          this.writes[outerKey] = Object.create(null);
          for (const [innerKey, entry] of Object.entries(innerMap)) {
            if (!Array.isArray(entry) || entry.length < 3) continue;
            this.writes[outerKey][innerKey] = [
              entry[0],
              entry[1],
              fromB64(entry[2]),
              entry[3],
            ];
          }
        }
      }
    } catch {
      // 文件损坏时退化为空存储，避免阻塞主进程启动
      this.storage = Object.create(null);
      this.writes = Object.create(null);
    }
  }

  private pruneThread(threadId: string, ns: string): void {
    const map = this.storage[threadId]?.[ns];
    if (!map) return;
    const ids = Object.keys(map).sort();
    const overflow = ids.length - this.maxCheckpointsPerThread;
    if (overflow <= 0) return;
    for (let i = 0; i < overflow; i += 1) {
      const dropId = ids[i];
      delete map[dropId];
      delete this.writes[JSON.stringify([threadId, ns, dropId])];
    }
  }

  private saveToDisk(): void {
    const out: SerializedStorageFile = {
      version: 1,
      storage: {},
      writes: {},
    };

    for (const [threadId, nsMap] of Object.entries(this.storage)) {
      out.storage[threadId] = {};
      for (const [ns, cpMap] of Object.entries(nsMap ?? {})) {
        out.storage[threadId][ns] = {};
        for (const [cpId, tuple] of Object.entries(cpMap ?? {})) {
          out.storage[threadId][ns][cpId] = [
            toB64(tuple[0]),
            toB64(tuple[1]),
            tuple[2],
          ];
        }
      }
    }

    for (const [outerKey, innerMap] of Object.entries(this.writes)) {
      out.writes[outerKey] = {};
      for (const [innerKey, entry] of Object.entries(innerMap ?? {})) {
        out.writes[outerKey][innerKey] = [
          entry[0],
          entry[1],
          toB64(entry[2]),
          entry[3],
        ];
      }
    }

    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(out), 'utf8');
    renameSync(tmp, this.filePath);
  }

  override async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
  ): Promise<RunnableConfig> {
    const nextConfig = await super.put(config, checkpoint, metadata);
    const threadId = config.configurable?.thread_id;
    const ns = config.configurable?.checkpoint_ns ?? '';
    if (typeof threadId === 'string' && threadId) {
      this.pruneThread(threadId, ns);
    }
    this.saveToDisk();
    return nextConfig;
  }

  override async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
    taskPath?: string,
  ): Promise<void> {
    const normalizedConfig: RunnableConfig = {
      ...config,
      configurable: {
        ...config.configurable,
        checkpoint_ns: config.configurable?.checkpoint_ns ?? '',
      },
    };
    await super.putWrites(normalizedConfig, writes, taskId, taskPath);
    this.saveToDisk();
  }

  override async deleteThread(threadId: string): Promise<void> {
    await super.deleteThread(threadId);
    this.saveToDisk();
  }
}
