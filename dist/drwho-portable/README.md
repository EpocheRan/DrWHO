# DrWHO 便携发行包

基于 release manifest（engine be84e05b33c889bafb5f46710ff7c1bda98132e2）生成；不要手工编辑本目录。

## 先决条件

- Node.js ≥ 18（只使用内置模块）
- 可选：DeepSeek Harness 用于多代理编排

## 自举

```powershell
.\bootstrap.cmd <新目录>
sh ./bootstrap.sh <新目录>
```

构建时已实际执行 init → judge → registry 检查；失败时不会替换旧 dist。
