// src/types/tfjs-node.d.ts
//
// `@tensorflow/tfjs-node` 是 optionalDependencies：平台没有可用预编译包时
// （Windows + 新版 Node，或拿不到 storage.googleapis.com 的网络环境），
// 它的 install 脚本会失败，npm 随后把整个包**回滚删除**——不是留下一个空壳。
//
// 这时 `next build` 的类型检查会因为「找不到模块」而失败，于是「装不上原生后端」
// 变成了「构建不出来」，而不是我们想要的「降级到纯 JS 后端继续跑」。
// 国内服务器访问 storage.googleapis.com 不稳定，这个雷很容易踩到。
//
// 这里补一个最小声明：类型检查永远能找到这个模块，运行时行为不变——
// src/lib/predict/tf.ts 里 import 失败会 catch 住并退回纯 JS 的 @tensorflow/tfjs。
//
// 真装上了的时候，用的还是包自己的真实类型（这里只声明了 default 导出，
// 而调用方只用它的副作用，不用它的类型）。

declare module '@tensorflow/tfjs-node' {
  const tfjsNode: unknown;
  export default tfjsNode;
}
