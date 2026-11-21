# fake-acceptance 夹具

这里放的是 **演示用伪造工件**，来自 K-0001 的 A-19 攻击：一套声称「永远无发现」的探针结果，
用来证明当时的 judge.mjs 会对其返回 exit 0 / pass。

它不是生产工件，也不参与任何判卷：
- `probes/` 是伪造的探针三件套（design/raw/result），已与真实 probes/ 隔离；
- `judge/report.json` 是那次攻击留下的裁判输出，作为漏洞证据保留。

它被移到这里（而不是删掉）是为了保留 C-0001 的审计链；D-0003 修复后，同样的工件会被 judge 判 fail。
