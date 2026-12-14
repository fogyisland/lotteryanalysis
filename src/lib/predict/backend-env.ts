// src/lib/predict/backend-env.ts
//
// 训练后端的环境变量名。
//
// 为什么单独一个文件：这个常量同时被**服务端**（src/lib/predict/tf.ts）与
// **客户端组件**（后台训练页）用到，而 tf.ts 里有 node:fs —— 客户端组件 import
// 它会直接炸构建（"the chunking context does not support external modules
// (request: node:fs)"）。
//
// 所以：**只放常量的模块**放这里，两边都从这里取 ✓

/**
 * 强制只用纯 JS 后端。
 *
 * 什么时候需要：装了原生后端，但**它在这台机器上不稳**（老 glibc、CPU 不支持
 * 那些指令、或者跟别的库抢线程）→ 训练跑到一半崩。设这个变量就绕开它。
 *
 * 代价：训练慢 3 倍（推理不受影响 —— 纯 JS 推理反而快 5.6 倍）。
 */
export const FORCE_PURE_JS_ENV = 'LOTTERY_FORCE_PURE_JS';
