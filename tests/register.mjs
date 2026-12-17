// 测试用模块解析钩子：让 Node 直接运行源码里的无扩展名 TypeScript 相对导入
import { registerHooks } from 'node:module'

const EXT_RE = /\.[cm]?[jt]sx?$/

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !EXT_RE.test(specifier)) {
      for (const candidate of [specifier + '.ts', specifier + '.tsx', specifier + '/index.ts']) {
        try {
          return nextResolve(candidate, context)
        } catch {
          // 试下一个扩展名
        }
      }
    }
    return nextResolve(specifier, context)
  },
})
