import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import type { Tensor } from '@tensorflow/tfjs';
import type { ScoringInput, ScoringProvider } from '../types';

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
  private importTfjs: (() => Promise<typeof import('@tensorflow/tfjs')>) | null = null;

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
        console.warn(`[DlProvider ${this.gameCode}] model load failed, using Dirichlet fallback:`, e);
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
        console.warn(`[DlProvider ${this.gameCode}] inference failed, using fallback:`, e);
      }
    }

    // Dirichlet fallback
    return this.dirichletFallback(N);
  }

  version(): string {
    return this.modelVersion;
  }

  private dirichletFallback(N: number): number[] {
    const samples = new Array(N).fill(1.0);
    let sum = 0;
    for (let i = 0; i < N; i++) {
      // Use exponential of -log(uniform) as gamma sample proxy
      samples[i] = -Math.log(Math.random() + 1e-10);
      sum += samples[i]!;
    }
    return samples.map((s) => s / sum);
  }

  private async tryLoadModel(): Promise<void> {
    if (!fs.existsSync(this.opts.modelPath)) {
      throw new Error(`model file not found: ${this.opts.modelPath}`);
    }

    // Dynamic import to avoid loading tfjs unless needed
    if (!this.importTfjs) {
      this.importTfjs = async () => {
        // Important: import tfjs-node FIRST to select native backend
        await import('@tensorflow/tfjs-node');
        return await import('@tensorflow/tfjs');
      };
    }
    const tf = await this.importTfjs();

    const model = await tf.loadLayersModel(`file://${this.opts.modelPath}`);
    const wrapped: LoadedModel = {
      predict: async (input: number[][]) => {
        const x = tf.tensor3d([input]);
        const yTensor = model.predict(x) as Tensor;
        // Squeeze batch dim: [1, N+1] from model output
        const squeezed = yTensor.as2D(1, yTensor.shape[yTensor.shape.length - 1]!) as Tensor;
        const y = squeezed.array() as Promise<number[][]>;
        x.dispose();
        squeezed.dispose();
        return await y;
      },
      dispose: () => model.dispose(),
    };
    this.model = wrapped;

    // Compute version hash from model.json + weights.bin
    this.modelVersion = this.computeVersionHash();
  }

  private computeVersionHash(): string {
    const modelJson = fs.readFileSync(this.opts.modelPath, 'utf-8');
    const weightsPath = this.opts.modelPath.replace('.json', '.weights.bin');
    const weights = fs.existsSync(weightsPath) ? fs.readFileSync(weightsPath) : Buffer.alloc(0);
    const h = crypto.createHash('sha256');
    h.update(modelJson);
    h.update(weights);
    return h.digest('hex').slice(0, 16);
  }
}