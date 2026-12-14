import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import type { Tensor } from '@tensorflow/tfjs';
import { loadLayersModelFromFile, loadTf, readTrainingMeta } from '../tf';
import { weightsPathForModel } from '../model-paths';
import type { ModelTrainingMeta, ScoringInput, ScoringProvider } from '../types';

export interface DlProviderOptions {
  modelPath: string; // path to model.json (e.g., data/models/ssq-model.json)
}

interface LoadedModel {
  predict(input: number[][]): Promise<number[][]>; // [batch=1, maxNum+1] logits
  dispose(): void;
}

export class DlProvider implements ScoringProvider {
  readonly name = 'dl' as const;
  private model: LoadedModel | null = null;
  private modelVersion: string = 'fallback';
  private meta: ModelTrainingMeta | null = null;

  constructor(
    private readonly gameCode: string,
    private readonly opts: DlProviderOptions
  ) {}

  async score(input: ScoringInput): Promise<number[]> {
    const { draws, maxNum } = input;
    const N = maxNum;

    // Try lazy-load model
    if (!this.model) {
      try {
        await this.tryLoadModel();
      } catch (e) {
        console.warn(`[DlProvider ${this.gameCode}] model load failed, using uniform fallback:`, e);
      }
    }

    if (this.model) {
      try {
        // Build sequence: most recent L=20 draws, multi-hot
        const L = 20;
        const seq = draws.slice(-L);
        const matrix: number[][] = [];
        for (const draw of seq) {
          const row = new Array(N + 1).fill(0);
          for (const num of draw) {
            if (num >= 1 && num <= N) row[num]! = 1;
          }
          matrix.push(row);
        }
        // Pad if fewer than L draws
        while (matrix.length < L) matrix.unshift(new Array(N + 1).fill(0));

        const logits = await this.model.predict(matrix);
        // logits is [1, N+1]; return [N] (1-indexed)
        // Apply softmax downstream - here we return raw logits
        const out = logits[0]!.slice(1, N + 1);
        return out;
      } catch (e) {
        console.warn(`[DlProvider ${this.gameCode}] inference failed, using uniform fallback:`, e);
      }
    }

    // 模型缺失时的确定性替补：均匀分布。
    // 之前用随机 Dirichlet 采样，会让每次点击「生成号码分析」得到不同结果，
    // 在 30% 权重下相当于给推荐组合注入随机噪声。均匀分布代表「无信息」，
    // 至少保证同一份数据、同一套参数得到可复现的输出。
    return this.uniformFallback(N);
  }

  version(): string {
    return this.modelVersion;
  }

  /**
   * 当前加载的模型自带的训练元数据。
   *
   * 模型没加载成功（文件缺失 / 推理报错）时返回 null —— 前端据此说明
   * 「深度学习分支按均匀分布参与」，而不是显示一个来路不明的版本号。
   */
  trainingMeta(): ModelTrainingMeta | null {
    return this.model ? this.meta : null;
  }

  dispose(): void {
    this.model?.dispose();
    this.model = null;
  }

  private uniformFallback(N: number): number[] {
    return new Array(N).fill(1 / N);
  }

  private async tryLoadModel(): Promise<void> {
    if (!fs.existsSync(this.opts.modelPath)) {
      throw new Error(`model file not found: ${this.opts.modelPath}`);
    }

    // 动态加载 tfjs，避免没用到模型时也把整个运行时读进内存。
    const { tf } = await loadTf();
    const model = await loadLayersModelFromFile(this.opts.modelPath);
    const wrapped: LoadedModel = {
      predict: async (input: number[][]) => {
        const x = tf.tensor3d([input]);
        let yTensor: Tensor | null = null;
        let squeezed: Tensor | null = null;
        try {
          yTensor = model.predict(x) as Tensor;
          // Squeeze batch dim: [1, N+1] from model output
          squeezed = yTensor.as2D(1, yTensor.shape[yTensor.shape.length - 1]!) as Tensor;
          return await (squeezed.array() as Promise<number[][]>);
        } finally {
          x.dispose();
          yTensor?.dispose();
          squeezed?.dispose();
        }
      },
      dispose: () => model.dispose(),
    };
    this.model = wrapped;
    this.meta = readTrainingMeta(this.opts.modelPath);

    // Compute version hash from model.json + weights.bin
    this.modelVersion = this.computeVersionHash();
  }

  private computeVersionHash(): string {
    // 哈希要反映「模型身份」：同样的权重 + 同样的拓扑 = 同一个模型。
    // 直接哈希 model.json 会把 weightsManifest 里的文件名也算进去——历史版本的文件名
    // 带版本号（<version>-weights.bin），于是同一个模型算出的哈希却不一致。
    // 所以先把 manifest 的 paths 归一化再哈希。
    const modelJson = fs.readFileSync(this.opts.modelPath, 'utf-8');
    let normalized = modelJson;
    try {
      const parsed = JSON.parse(modelJson) as { weightsManifest?: Array<{ paths?: string[] }> };
      if (Array.isArray(parsed.weightsManifest)) {
        for (const group of parsed.weightsManifest) {
          if (Array.isArray(group.paths)) group.paths = ['<weights>'];
        }
        normalized = JSON.stringify(parsed);
      }
    } catch {
      // 解析失败就按原文哈希
    }
    const weightsPath = weightsPathForModel(this.opts.modelPath);
    const weights = fs.existsSync(weightsPath) ? fs.readFileSync(weightsPath) : Buffer.alloc(0);
    const h = crypto.createHash('sha256');
    h.update(normalized);
    h.update(weights);
    return h.digest('hex').slice(0, 16);
  }
}