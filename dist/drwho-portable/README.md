# DrWHO 便携发行包

基于 release manifest（engine a04f16139b6345343d3b54e385d5bf75f8ce8a43）生成；不要手工编辑本目录。

## 先决条件

- Node.js ≥ 18（只使用内置模块）
- 可选：DeepSeek Harness 用于多代理编排

## 自举

```powershell
.\bootstrap.cmd <新目录>
sh ./bootstrap.sh <新目录>
```

构建时已实际执行 init → judge → registry 检查；失败时不会替换旧 dist。
