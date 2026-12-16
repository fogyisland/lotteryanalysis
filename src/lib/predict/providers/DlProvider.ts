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

/**
 * 进程级的模型缓存条目。
 *
 * 为什么要共享：`runPredict` 每次请求都新建一个 DlProvider，并在 finally 里
 * dispose —— 于是**每一次预测**都要重新读 model.json + weights.bin、重建
 * tf.LayersModel。训练出来的模型是几百 KB 的小网络，但 tfjs 的装载开销
 * （JSON 解析、权重张量分配、算子图构建）要几百毫秒到数秒，且每次都会
 * 让 RSS 抖一下。预测是交互式入口（点一次按钮 = 一次请求），这个代价完全
 * 不该重复支付。
 *
 * 失效方式：key 里带上 model.json / weights.bin 的 mtimeMs + size，
 * 重新训练覆盖权重后 key 变化 → 下次请求自然装载新模型；旧条目留在缓存里
 * 等着被淘汰（数量有上限，见 MAX_SHARED_MODELS）。
 */
interface SharedModel {
  key: string;
  loaded: LoadedModel;
  meta: ModelTrainingMeta | null;
  version: string;
  /** 正在使用它的 provider 实例数：> 0 时不能被淘汰（否则推理会中途失手）。 */
  refs: number;
  lastUsed: number;
}

const MAX_SHARED_MODELS = 8;
const sharedModels = new Map<string, SharedModel>();
const inflightLoads = new Map<string, Promise<SharedModel>>();

/** 淘汰最久未用、且没有实例在用的条目（腾出槽位）。 */
function evictIfNeeded(): void {
  while (sharedModels.size >= MAX_SHARED_MODELS) {
    let victim: SharedModel | null = null;
    for (const entry of sharedModels.values()) {
      if (entry.refs > 0) continue;
      if (!victim || entry.lastUsed < victim.lastUsed) victim = entry;
    }
    if (!victim) return; // 全都在用：宁可暂时超出上限，也不打断推理
    sharedModels.delete(victim.key);
    try {
      victim.loaded.dispose();
    } catch (error) {
      console.warn('[DlProvider] 淘汰模型失败：', error);
    }
  }
}

/**
 * 单个 DlProvider 里的模型装载失败计数上限。
 *
 * 模型文件缺失 / 权重损坏时，tryLoadModel 会每次请求都抛一次；没有这个
 * 闸门的话，一个坏文件会让每个预测请求都白跑一遍文件系统检查 + tfjs
 * 初始化（在手机上表现为「点按钮要等很久」）。
 */
const MAX_LOAD_ATTEMPTS = 3;

/**
 * 校验模型输出能不能用（宽度对不对、有没有 NaN/Inf）。
 *
 * 为什么要单独抽成纯函数：这两个失败模式都不会让 predict() 抛错，
 * 只会安静地吐出一串坏数据，然后**污染整个融合分数** ——
 * 组合生成器按分数排序，NaN 比较恒为 false → 排序保持原顺序 →
 * 页面显示「01 02 03 04 05 + 07 09」这种看起来正常、其实是兜底的结果。
 * 抽出来是为了能直接单测（现场就是靠这个查出来的）。
 *
 * @param values  模型输出（已按位置裁剪过的扁平向量）
 * @param expectedLength 期望长度（positions × 号码池大小）
 */
export function validateModelOutput(
  values: number[],
  expectedLength: number,
): { ok: boolean; reason: string | null } {
  if (values.length !== expectedLength) {
    return {
      ok: false,
      reason: `模型输出宽度 ${values.length} ≠ 期望 ${expectedLength}（模型与该彩种不匹配？）`,
    };
  }
  if (!values.every((value) => Number.isFinite(value))) {
    return {
      ok: false,
      reason: '模型输出包含 NaN/Inf（训练发散或权重损坏）',
    };
  }
  return { ok: true, reason: null };
}

export class DlProvider implements ScoringProvider {
  readonly name = 'dl' as const;
  private model: LoadedModel | null = null;
  private modelVersion: string = 'fallback';
  private meta: ModelTrainingMeta | null = null;
  private shared: SharedModel | null = null;
  private loadAttempts = 0;
  /**
   * 模型「加载成功但用不了」（输出 NaN / 形状不对）。
   *
   * 这种模型比没有模型更糟：NaN 会污染整个融合分数，组合生成器会吐出
   * 「01 02 03 04 05」这种假结果。降级后按「没有模型」处理 ——
   * 该分支按均匀分布参与融合，页面显示「深度学习模型：未加载」。
   */
  private degraded = false;

  constructor(
    private readonly gameCode: string,
    private readonly opts: DlProviderOptions
  ) {}

  async score(input: ScoringInput): Promise<number[]> {
    const { draws, maxNum } = input;
    const N = maxNum;
    const positions = input.positions && input.positions > 1 ? input.positions : 1;
    const flatSize = positions * N;
    // 一期开几个号（袋模型用它换算「每号开出来的概率」口径）。
    const pickCount = Math.max(1, input.pickCount ?? 1);

    // Try lazy-load model
    if (!this.model && this.loadAttempts < MAX_LOAD_ATTEMPTS) {
      try {
        await this.tryLoadModel();
      } catch (e) {
        this.loadAttempts += 1;
        console.warn(`[DlProvider ${this.gameCode}] model load failed, using uniform fallback:`, e);
      }
    }

    if (this.model) {
      // 拓扑与调用方要求的形状必须一致：数字型彩种切换成按位建模后，
      // 旧的袋模型（多层 multi-hot）不能继续拿去当分位模型用 —— 输出宽度
      // 都不一样，硬喂只会得到形状错误，不如明确说明「没有可用模型」。
      const modelArch = this.meta?.arch ?? 'bag';
      const expectedArch = positions > 1 ? 'positional' : 'bag';
      if (modelArch !== expectedArch) {
        console.warn(
          `[DlProvider ${this.gameCode}] 模型编码方式不匹配（模型 ${modelArch}，需要 ${expectedArch}），按均匀分布参与融合`,
        );
        // 同样要降级：编码不匹配时这个模型**不能用了**，
        // 页面若还显示「深度学习模型 <版本号> 已加载」，用户会以为这一路在算 ——
        // 实际它是均匀分布（现场：数字型彩种的老袋模型）。
        this.degrade();
        return this.uniformFallback(flatSize, positions, N, pickCount);
      }

      try {
        const L = 20;
        const seq = draws.slice(-L);
        const width = positions > 1 ? positions * N : N + 1;
        const matrix: number[][] = [];
        for (const draw of seq) {
          const row = new Array(width).fill(0);
          if (positions > 1) {
            for (let position = 0; position < positions; position++) {
              const num = draw[position];
              if (num === undefined || num < 1 || num > N) continue;
              row[position * N + (num - 1)] = 1;
            }
          } else {
            for (const num of draw) {
              if (num >= 1 && num <= N) row[num] = 1;
            }
          }
          matrix.push(row);
        }
        // Pad if fewer than L draws
        while (matrix.length < L) matrix.unshift(new Array(width).fill(0));

        const logits = await this.model.predict(matrix);
        // ⚠ **必须校验输出的有限性与长度**。
        //
        // 训练发散（权重变成 NaN）或模型形状不对（拿了别的彩种的模型）时，
        // predict() 不会抛错，只会吐出一串 NaN / 长度不对的向量。
        // 这些值一路传到融合：NaN 会把**整个融合分数**变成 NaN，
        // 而组合生成器按分数排序，NaN 比较恒为 false → 排序保持原顺序 →
        // 于是吐出「01 02 03 04 05 + 07 09」这种**看起来像预测、其实是兜底**
        // 的结果（现场就是这么发现的：大乐透页的预测永远是 1 2 3 4 5）。
        //
        // 这里把「坏掉的模型」降级成「没有模型」：按均匀分布参与融合，
        // 并把版本标记成 fallback，页面会如实显示「深度学习模型：未加载」。
        const raw = positions > 1
          ? logits[0]!.slice(0, flatSize)
          : logits[0]!.slice(1, N + 1);
        const check = validateModelOutput(raw, flatSize);
        if (!check.ok) {
          console.warn(
            `[DlProvider ${this.gameCode}] ${check.reason} —— 按均匀分布参与融合`,
          );
          this.degrade();
          return this.uniformFallback(flatSize, positions, N, pickCount);
        }
        return raw;
      } catch (e) {
        console.warn(`[DlProvider ${this.gameCode}] inference failed, using uniform fallback:`, e);
      }
    }

    // 模型缺失时的确定性替补：均匀分布。
    // 之前用随机 Dirichlet 采样，会让每次点击「生成号码分析」得到不同结果，
    // 在 30% 权重下相当于给推荐组合注入随机噪声。均匀分布代表「无信息」，
    // 至少保证同一份数据、同一套参数得到可复现的输出。
    return this.uniformFallback(flatSize, positions, N, pickCount);
  }

  version(): string {
    return this.degraded ? 'fallback' : this.modelVersion;
  }

  /**
   * 当前加载的模型自带的训练元数据。
   *
   * 模型没加载成功（文件缺失 / 推理报错 / 输出损坏）时返回 null ——
   * 前端据此说明「深度学习分支按均匀分布参与」，而不是显示一个来路不明的版本号。
   */
  trainingMeta(): ModelTrainingMeta | null {
    return this.model && !this.degraded ? this.meta : null;
  }

  /** 把「加载成功但用不了」的模型降级成「没有模型」。 */
  private degrade(): void {
    this.degraded = true;
    this.modelVersion = 'fallback';
    this.meta = null;
  }

  dispose(): void {
    // 只断开实例对共享模型的引用，**不**销毁模型本体：它是进程级缓存，
    // 下一个请求还要用（见文件头的 sharedModels 说明）。
    if (this.shared) {
      this.shared.refs = Math.max(0, this.shared.refs - 1);
      this.shared.lastUsed = Date.now();
      this.shared = null;
    }
    this.model = null;
  }

  /**
   * 「没有模型」时的替补分布。
   *
   * ⚠ 口径必须和其它分支一致，否则这一路的量级会差 k 倍
   * （融合时被当成几乎没有信息 —— 训练了模型也看不出变化）：
   *   · 袋模型：每个号码**开出来的概率** = 一期号码个数 / 号码池大小
   *     （快乐8 = 20/80 = 0.25，合计 20；双色球 = 6/33，合计 6）。
   *   · 按位模型：每位一个类别分布 → 该位内每号 1/号码池大小
   *     （每位合计 1，后面 normalizeSlices 逐位归一时才是对的）。
   */
  private uniformFallback(flatSize: number, positions: number, poolSize: number, pickCount: number): number[] {
    if (positions > 1) {
      return new Array(flatSize).fill(1 / poolSize);
    }
    return new Array(flatSize).fill(pickCount / poolSize);
  }

  /** 缓存 key：路径 + 模型文件的 mtime/大小（重新训练后自然失效）。 */
  private cacheKey(): string {
    const parts: string[] = [this.gameCode, this.opts.modelPath];
    try {
      const stat = fs.statSync(this.opts.modelPath);
      parts.push(`${stat.mtimeMs}:${stat.size}`);
      const weightsPath = weightsPathForModel(this.opts.modelPath);
      if (fs.existsSync(weightsPath)) {
        const wstat = fs.statSync(weightsPath);
        parts.push(`${wstat.mtimeMs}:${wstat.size}`);
      }
    } catch {
      // 文件不存在时就走「装载失败」分支，key 只由路径决定。
    }
    return parts.join('|');
  }

  private attach(shared: SharedModel): void {
    this.shared = shared;
    this.model = shared.loaded;
    this.meta = shared.meta;
    this.modelVersion = shared.version;
  }

  private async tryLoadModel(): Promise<void> {
    if (!fs.existsSync(/*turbopackIgnore: true*/ this.opts.modelPath)) {
      throw new Error(`model file not found: ${this.opts.modelPath}`);
    }

    const key = this.cacheKey();
    const hit = sharedModels.get(key);
    if (hit) {
      hit.refs += 1;
      hit.lastUsed = Date.now();
      this.attach(hit);
      return;
    }

    // 并发请求共享同一次装载：否则同时点两次会各自读一遍权重。
    let inflight = inflightLoads.get(key);
    if (!inflight) {
      inflight = this.loadShared(key);
      inflightLoads.set(key, inflight);
      void inflight.finally(() => inflightLoads.delete(key)).catch(() => {
        // 失败已经由 await 的一方处理；这里只是清理在途表。
      });
    }
    const shared = await inflight;
    shared.refs += 1;
    shared.lastUsed = Date.now();
    this.attach(shared);
  }

  private async loadShared(key: string): Promise<SharedModel> {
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

    evictIfNeeded();
    const shared: SharedModel = {
      key,
      loaded: wrapped,
      meta: readTrainingMeta(this.opts.modelPath),
      // 哈希要反映「模型身份」：同样的权重 + 同样的拓扑 = 同一个模型。
      version: this.computeVersionHash(),
      refs: 0,
      lastUsed: Date.now(),
    };
    sharedModels.set(key, shared);
    return shared;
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