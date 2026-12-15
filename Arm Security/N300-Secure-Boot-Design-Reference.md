# N300 Secure Boot 设计参考

> * **文档类型**：技术 Wiki
> * **状态**：Draft
> * **版本**：v0.3
> * **来源基线**：`Arm_Platform_Security_Boot_Guide_Overview_v0.6.md`
> * **拆分原则**：保留原文技术结论与术语；调整文档边界、标题编号和交叉引用。

## Change History

| 版本 | 日期 | 修改内容 |
| :--- | :--- | :--- |
| Draft v0.1 | 2026-12-11 | 从原 v0.6 拆分形成独立专题文档；保留原始分析内容，调整文档边界与参考资料归属。 |
| Draft v0.2 | 2026-12-11 | 将原第 15\~17 章重编号为独立章节 1.\~9.，补回 3 处 Mermaid 标记，清理多余转义符并补充 Wiki 互链。 |
| Draft v0.3 | 2026-12-11 | 修正独立拆分后的视角措辞（第 6 节、第 9 节），补充 `SPE` 术语衔接与 `02` 篇 Smepmp 交叉引用，移除多余 `---` 分隔线。 |

## 文档定位

本文整理 Nuclei N300 参考模型、SoC 能力边界、单核 BootROM 与 HSM 两级模型、Baseline 启动方案、A/B 更新、Mailbox 安全边界及待核实事项。文中厂商特性按原文证据状态保留，不应将待验证内容视为目标芯片既有能力。

## 1. N300 内核能力、SoC 集成能力与证据边界

本节必须区分 **CPU IP 能力** 与 **SoC 平台能力**。N300 是处理器核 IP；BootROM、OTP/eFuse、总线防火墙、IOPMP、FRTDEC、独立 HSM 等通常属于 SoC 集成层或特定芯片方案，不能仅凭“采用 N300”推断其存在。

| 层次 | N300 内核侧可能涉及的能力 | SoC 集成层需要确认/补齐的能力 | 当前文档中的证据状态 |
| :--- | :--- | :--- | :--- |
| 执行与隔离 | M/U 模式及 PMP；具体是否包含 sMPU、TEE 相关扩展取决于 N300 配置和授权 IP 版本 | 总线防火墙、IOPMP、DMA Master 访问控制；若采用独立安全域，还需定义跨域互连 | PMP 属于需以对应 N300 配置手册确认的 IP 能力；IOPMP 是 SoC 侧需求，不应归入 CPU PMP |
| 可信存储 | ILM/DLM、Cache 等是否存在及容量/属性取决于具体配置 | Mask Boot ROM、OTP/eFuse、可信 SRAM、密钥隔离与访问控制 | ILM/DLM/ECC 等配置需以具体 SoC/CPU 配置报告确认 |
| 密码学 | 标量密码指令扩展（若所选核配置支持）或 NICE 类协处理器接口（若集成） | SHA、签名验证、AES/SM4、TRNG、密钥派生及安全密钥槽 | 不能将指令扩展等同于完整 Secure Boot 密码子系统；算法支持需逐项核实 |
| 调试与复位 | RISC-V Debug 接口能力取决于核配置 | 生命周期控制、JTAG TAP 门控、Authenticated Debug、Reset Vector 锁定 | Debug 标准接口不自动提供产品级调试授权策略 |
| 启动与更新 | CPU 执行 BootROM/Bootloader | Reset 入口、启动介质控制、镜像认证、A/B 槽、Recovery | BootROM 和更新策略属于 SoC/固件实现，非 N300 内核自动提供 |

**必须避免的推断：**

1. PMP 只约束由对应 Hart 发起的受保护物理访存，不能自动约束独立 DMA、显示/网络/存储控制器等总线主设备。
2. PMP 不等于完整 TEE。若 M-Mode 软件本身不可信，PMP 通常不能阻止其访问未锁定的区域；需要明确可信 M-Mode 代码、PMP 锁定策略和安全服务边界。
3. 有 K 扩展或 NICE 接口不代表 SoC 已经具备可供 BootROM 使用的完整密码学服务。还需确认启动阶段可访问性、密钥输入/输出路径、算法实现和故障处理。
4. N300 的具体指令扩展、PMP 项数、ILM/DLM、Cache、Debug 等配置必须以目标芯片的 IP 配置和集成文档为准。

## 2. 芯来官方的两种安全启动参考模型

芯来公开资料中可见若干安全启动实现模型，可用于与 Arm PSG 的 Baseline / Assisted 架构进行概念比较。**“高度契合”不表示两者规范等价，也不表示 PSG 认证了 Nuclei 实现。** 本节中涉及具体芯片、寄存器、算法、工具和 HSM 时序的内容，必须按下文证据表核对对应产品版本。

### 2.1 模型 A：单核 BootROM 模型（参考 Nuclei EcoChip T0，对应 PSG Baseline）

* **启动介质与双镜像容错**：上电后固定进入片上 **BootROM（BROM）**，通过 4 根 Boot PIN（`PAD_IOMUX_156`\~`159`）路由至串口 DFU（USART0 自动波特率）、片上 ILM、QSPI NOR Flash（`FLASH0`/`FLASH2`）或 SD/eMMC。SD/eMMC 模式下支持按 GPT 分区（`fsbl1`/`fsbl2`）或固定 LBA 偏移（`LBA128`/`LBA640`）依次校验，主镜像失败自动回退备镜像；Flash 模式亦支持勾选 **Second Image** 备份镜像。
* **eFuse 角色分组与控制位**：区分 **CM（芯片厂商侧，eFuse Group 0）** 与 **SM（系统厂商侧，eFuse Group 3\~5）**，用于存放对称密钥/IV/DEK、非对称验签公钥，以及 **Secure Boot 使能位**、**Life Cycle（量产强制验签）**、**Lock Bootloader（锁定 Bootloader 更新）** 和 **Secure Version（防回滚版本号）**。
* **签名算法与加密执行路径应分别理解**：文档列出的 `ED25519`、`SM2`、`RSA2048`、`RSA4096` 与 `SHA256`/`SHA384`/`SM3` 属于镜像签名/摘要组合；`AES-CBC`、`SM4-CBC` 及 FRTDEC 的 `AES-CTR`/`SM4-CTR` 属于镜像加密/解密路径，二者不能混为一项安全能力。
  * **加载至 SRAM/ILM 执行**：文档描述可使用 `AES-128-CBC` / `AES-256-CBC` / `SM4-CBC` 加密镜像，再由 BROM 执行相应解密和签名/完整性检查。`Plaint Check` 是资料中出现的功能名称；其具体检查对象、算法、触发条件和失败行为应以对应版本的官方手册/工具说明为准，不能仅凭名称推断其等同于 AEAD 或数字签名。
  * **FRTDEC 在线流解密 XIP 执行**：针对 Flash XIP 场景，资料描述 FRTDEC 支持 `AES-128-CTR` / `SM4-CTR`，最多配置 4 个独立 Region（`0~3`），并配置 Key、Nonce0/Nonce1 及地址范围，实现总线读取时透明流解密。**CTR 模式本身只提供加密/解密，不提供密文完整性认证**；因此 FRTDEC 不能替代 BootROM/可信固件对镜像来源和完整性的认证。必须确认 XIP 镜像的签名验证覆盖范围、验证时机，以及验证后是否可能被外部 Flash、总线主设备或配置变更影响。
* **配套工具**：提供上位机与命令行打包工具，一键完成加头、加密、签名、生成 eFuse 配置文件及 UART DFU 烧录。

### 2.2 模型 B：Nuclei HSM 子系统两级模型（对应 PSG Assisted + On-chip）

* **硬件组成**：在 Host 旁集成紧耦合的 **HSM 安全子系统**，包含安全核（可选 **N300 / NS300 / NA300**）、独占 **`BROM`** 与 **`EFUSE`**、密码引擎（`CRYP` / `ACRYP` / `HASH` / `TRNG`），以及作为 Host 访问 HSM 唯一硬件通道的 **`MAILBOX`**。
* **两级信任链（芯片级 → 系统级）**：

```mermaid
sequenceDiagram
    participant Power as SoC 上电复位
    participant HSM_ROM as HSM BROM（芯片厂商）
    participant NSBS as HSM 一级固件 NSBS
    participant Host as Host CPU（如 N300）

    Power->>HSM_ROM: HSM 核率先释放复位（Host 保持复位/隔离）
    HSM_ROM->>HSM_ROM: 读取 eFuse 芯片厂商公钥，验签并解密 NSBS
    HSM_ROM->>NSBS: 跳转执行 NSBS
    NSBS->>NSBS: 读取系统厂商公钥，验签 Host 固件 + 防回滚检查
    NSBS-->>Host: 校验通过，配置硬件流解密并释放 Host 复位
    Host->>NSBS: 运行期通过 MAILBOX 请求密钥/加解密/eFuse 服务
```

* **密钥封装与生命周期**：芯片厂商与系统厂商各自拥有独立密钥对与对称根密钥；支持 **RFC 3394（AES Key Wrap）** 与 **GB/T 36624-2018（SM4 密钥封装）**，并具备开发/量产生命周期切换、备份密钥、密钥销毁、防回滚与 Flash **on-the-fly 硬件流解密**能力。
* **运行时安全服务与 NSTools**：`NSBS` 在启动后常驻 HSM，通过 **`MAILBOX`** 为 Host 提供密钥管理、加解密、哈希、密钥生成及受控 eFuse 烧写服务；配套 **`NSTools`** 上位机工具支持两级镜像打包、eFuse 配置、DFU 烧写，覆盖 RTL 全流程仿真到 FPGA 原型验证。

### 2.3 三种 N300 落地路线选型对比

| 评估维度 | 路线 A：自研 N300 BootROM + MCUboot | 路线 B：EcoChip T0 类单核模型 | 路线 C：HSM 两级模型 |
| :--- | :--- | :--- | :--- |
| 架构定位 | Baseline 思路 | Baseline + 在线解密能力 | 概念上对应 Assisted + On-chip |
| 初始信任根 | SoC Mask ROM + OTP/eFuse 根公钥/Hash | 芯片 BootROM 与其受保护根密钥 | HSM BROM 与其受保护根密钥 |
| 主核释放控制 | BootROM 在验证 Stage 1 后继续执行主核启动 | 由 SoC BootROM 控制；具体复位控制需查目标芯片 | 若设计如此，HSM 在验证 Host 镜像后释放 Host；需核对实际复位/隔离硬件 |
| 镜像完整性 | BootROM/Bootloader 签名与 Hash 验证 | BROM 的签名/Hash 检查；FRTDEC 本身不提供认证 | HSM 验证 Host 镜像；需明确验证覆盖范围与 XIP 数据完整性 |
| 密钥保护 | 依赖 OTP/eFuse 与 SoC 访问控制 | 依赖芯片 eFuse、BROM 与安全访问控制 | HSM 独占密钥区，Host 经受控接口请求服务 |
| DMA/总线隔离 | 必须由 SoC IOPMP/防火墙补齐 | 必须确认 FRTDEC 与其他总线防护不能替代 DMA 访问控制 | 必须定义 Host、HSM、DMA Master 之间的访问矩阵 |
| 运行期安全服务 | 若需要，需保留可信 M-Mode 服务或独立安全核 | 取决于 T0 的安全固件/硬件接口 | 可由常驻 HSM 固件提供，但 Mailbox 必须实施授权与输入校验 |
| 防回滚 | OTP/NVM 计数器及提交状态机 | 需确认 Secure Version 的粒度、更新时机与失败恢复 | 需确认 HSM 计数器归属、更新授权和故障恢复 |
| 主要代价 | 需自研 ROM、安全存储和访问控制，软件集成责任较大 | 依赖特定 SoC IP、工具和配置，XIP 安全边界需仔细验证 | 硬件面积、功耗、验证复杂度和固件维护成本较高 |
| 适用条件 | 成本敏感且 SoC 能提供可信 RAM、OTP 和 DMA 防护 | 需要加密 XIP，且能另行满足镜像认证和访问控制 | 多方供应链、主核释放前验证、密钥与 Host 物理隔离有明确需求 |

**选型提醒**：三条路线不是“低/中/高安全等级”的自动排序。最终安全性取决于根密钥保护、镜像认证覆盖、DMA 隔离、调试生命周期、防回滚和恢复机制是否闭合。FRTDEC 只能作为机密性/在线解密设施，不能单独作为路线 B 的完整性优势。

## 3. 基于 N300 的 Baseline 两阶段启动参考设计

若不引入独立 HSM 子系统，可采用 **Boot ROM + 可更新 Stage 1 Bootloader** 的 Baseline 思路。但必须先决定产品是否需要启动后的持续安全服务。

### 3.1 两种运行期模型不能混为一谈

| 模型 | 启动后的 M-Mode 归属 | 适用情况 | 主要限制 |
| :--- | :--- | :--- | :--- |
| Boot-only | BootROM/Stage 1 完成验证后，将控制权交给最终固件；不承诺保留独立安全监控服务 | 只需要启动期镜像认证、防回滚和安全启动策略的简单 MCU | 若运行期需要密钥服务、安全存储、受控调试等，必须另行设计服务主体 |
| Resident Secure Monitor | 保留一段受保护的 M-Mode Monitor，U-Mode RTOS/App 通过受控调用请求安全服务 | 需要运行期密钥服务、受保护计数器、调试授权或可信服务的产品 | 需要定义 ECALL/陷入入口、参数校验、服务权限、重入/并发、异常恢复和 Monitor 更新策略 |

**重要边界**：M-Mode 是最高特权级，不天然等于安全世界。若普通或可更新软件长期运行在 M-Mode，它通常可以绕过针对 U-Mode 的 PMP 保护。因此 Resident Secure Monitor 模型必须让可信 Monitor 独占 M-Mode，其他非可信软件运行在受限特权级；如果系统需要让其他 M-Mode 代码运行，则必须另有硬件隔离机制，不能仅依赖传统 PMP（可参见《RISC-V Secure Boot 架构与 Arm PSG 机制映射》第 3.3 节关于 Smepmp 的讨论；若目标 N300 未配置 Smepmp 或 sMPU/TEE 扩展，M-Mode 自身隔离边界需格外谨慎）。

### 3.2 启动流程（概念参考）

```mermaid
flowchart TD
    A["SoC Reset"] --> B["Stage 0: Mask Boot ROM（不可变）"]
    B --> C["建立最小安全状态：锁定启动入口/调试策略，约束 DMA 与其他 Hart"]
    C --> D["读取受保护的根公钥标识、生命周期和回滚状态"]
    D --> E["从启动介质读取 Stage 1 到可信 RAM"]
    E --> F["验证 Manifest、签名、镜像 Hash、目标设备和版本"]
    F -->|失败| G["拒绝执行：进入受限 Recovery 或安全停机"]
    F -->|通过| H["固定已验证镜像，执行必要的缓存/取指同步"]
    H --> I["Stage 1 Bootloader（可更新）"]
    I --> J["选择候选镜像并复制到可信 RAM"]
    J --> K["再次验证镜像签名、Hash、设备类型和回滚策略"]
    K -->|失败| L["标记候选镜像失败，尝试已确认镜像或 Recovery"]
    K -->|通过| M["配置 CPU、DMA、外设访问控制"]
    M --> N{"是否需要运行期安全服务？"}
    N -->|否| O["启动已验证的最终固件"]
    N -->|是| P["保留受保护的 M-Mode Secure Monitor"]
    P --> Q["U-Mode RTOS/App 通过受控调用使用安全服务"]
```

**实现要点：**

1. **可信加载与 TOCTOU**：从不可信外部 Flash 加载可信镜像（对应 PSG 中的 SPE 镜像）时，应先复制到可信 RAM，再对该 RAM 中的最终执行内容计算 Hash 并验证。验证完成后必须防止 DMA、其他 Hart、调试口或其他总线主设备修改该区域。
2. **缓存一致性**：若镜像由数据侧写入 RAM、随后由指令侧执行，必须按具体 CPU/Cache 架构执行所需的 D-cache clean、I-cache invalidate 和 `fence.i`。`fence.i` 是指令流同步，不应被描述为通用的数据 Cache clean 操作；是否需要 Zifencei 以及具体操作序列，以目标核手册为准。
3. **PMP 配置**：在进入低特权级前配置 PMP 区域，保护 Boot ROM 映射、可信 RAM、Monitor、密钥寄存器窗口和共享缓冲区。PMP 的 `L=1` 会锁定对应配置直至复位，并使该项的权限也约束 M-Mode 访问；未锁定项通常不会限制 M-Mode。必须结合 PMP 匹配优先级、TOR/NA4/NAPOT、权限组合和目标核实现验证。
4. **PMP 不保护 DMA**：所有 DMA、其他总线 Master 和可能访问可信 RAM 的调试/测试路径，都必须由 SoC 侧 IOPMP、总线防火墙或等效机制约束。应形成 Master × Memory Region 的访问控制矩阵。
5. **密钥生命周期**：临时密钥在不再需要时清除；长期密钥不应以明文交给普通软件。若运行期需要加解密或 eFuse 服务，应由受保护 Monitor 或独立安全子系统提供。
6. **失败策略**：验证失败的镜像不得执行。Recovery 只能接受同样经过认证、设备匹配和防回滚检查的镜像；UART/USB/DFU 只是传输通道，不是信任来源。

### 3.3 A/B 升级与防回滚提交状态机

A/B 双槽不能简单理解为“新镜像验证通过就把版本计数器加一”。必须区分镜像认证、试启动、启动确认和防回滚提交。

```mermaid
stateDiagram-v2
    [*] --> Confirmed: 当前槽 A 已确认
    Confirmed --> CandidateWritten: 将新镜像写入槽 B
    CandidateWritten --> CandidateVerified: 验证签名/Hash/设备/版本
    CandidateWritten --> Confirmed: 写入或验证失败，继续使用 A
    CandidateVerified --> TrialBoot: 标记 B 为待试启动
    TrialBoot --> ConfirmedNew: B 启动并通过健康检查，写入确认标记
    TrialBoot --> RollbackA: B 启动失败/超时/看门狗复位
    RollbackA --> Confirmed: 回到 A
    ConfirmedNew --> CounterCommit: 提升对应防回滚计数器
    CounterCommit --> [*]
```

建议实现以下步骤：

1. 将候选镜像写入非活动槽，写入完成后重新读取并验证，避免把下载过程中的数据直接视为可信镜像。
2. 验证候选镜像的签名、Hash、产品/镜像类型和版本；此时不要仅因“签名通过”就立即永久提升 OTP 单调计数器。
3. 将候选槽标记为 Trial，设置有界试启动次数；试启动状态和计数必须采用抗掉电的元数据更新方式。
4. 新镜像完成产品定义的健康检查后，由可信启动组件确认该槽；确认标记必须防止 NSPE 任意伪造。
5. 在确认后按产品策略提交防回滚计数器。计数器一旦提升，旧版本低于计数器的镜像将不可再启动，因此必须先保证新槽已可用且确认状态可靠。
6. 若在计数器提交过程中掉电，启动代码必须能够从持久化状态判断当前版本策略，不能出现“计数器已提升但只有旧镜像可用”的不可恢复状态。

**硬件/存储限制**：OTP/eFuse 通常不可回退，适合单调版本状态，但更新次数有限；可写 NVM 需要防篡改、防回放和掉电一致性保护。不能笼统认为所有 OTP 都必须采用 Hamming Weight 编码；具体编码取决于 eFuse 编程特性和芯片安全设计。

## 4. 可参考的开源代码与工程实例

* **芯来官方 SDK（`Nuclei-Software/nuclei-sdk`）**：可作为启动汇编、链接脚本、驱动和 PMP 等平台适配的研究入口。是否包含目标 N300 配置所需的 sMPU/TEE、安全启动或 M-Mode/U-Mode 示例，必须以选定 SDK 版本的目录、源码和配置文件逐项确认；不能仅凭仓库名称认定已具备产品级安全启动。
* **量产参考：兆易创新 GD32VW553（基于 Nuclei N307）AN260**：完整展示了 N300 系列内核在量产 MCU 上的安全启动实践（Secure ROM + eFuse ROTPK Hash + MBL 第二阶段 Bootloader + ECDSA-P256 / 证书链 + `riscv-nuclei-elf-` 签名打包脚本）。
* **开源安全 Bootloader**：
  * **MCUboot（`mcu-tools/mcuboot`，Apache-2.0）**：可作为 MCU 安全 Bootloader 的候选软件框架，具有镜像签名、imgtool、TLV 元数据、升级/回滚等机制。RISC-V 架构支持不等于目标 N300 板级移植已完成；需要验证启动适配、Flash 驱动、密钥后端、Cache/`fence.i`、防回滚存储和 Recovery 路径。
  * **wolfBoot（`wolfSSL/wolfBoot`）**：可作为另一候选实现进行比较。需根据实际版本确认许可证选项、RISC-V 端口、目标核适配、密码算法配置和防回滚后端；不能将上游支持等同于目标 SoC 已完成验证。
* **密码学库**：
  * **Mbed TLS（Apache-2.0）**：MCUboot 默认后端，可通过 `MBEDTLS_*_ALT` 对接硬件密码引擎或 NICE 指令。
  * **micro-ecc / TinyCrypt**：可研究其代码尺寸和算法覆盖，但是否适合 Mask ROM 必须基于目标编译选项、优化等级、栈/堆占用、侧信道要求和安全审计结果实测；不应仅以“≤ 32 KB”作为通用适用结论。

## 5. HSM 与 Host 之间的 Mailbox 安全边界

若采用 HSM 两级模型，Mailbox 是 Host 与 HSM 之间的安全服务入口，不应仅把它视为普通消息队列。必须明确以下边界：

| 检查项 | 必须回答的问题 | 设计要求 |
| :--- | :--- | :--- |
| 访问控制 | 哪些 Host 特权级、DMA Master 或其他核可以访问 Mailbox？ | 只允许授权 Master 访问；必要时由总线防火墙限制寄存器与共享内存窗口 |
| 命令授权 | Host 是否能请求任意密钥、任意 eFuse 操作？ | 按命令类型、调用者身份和生命周期实施白名单/权限检查 |
| 密钥隔离 | 密钥是否会经 Mailbox 返回 Host？ | 优先在 HSM 内部使用密钥，只返回操作结果或受策略允许的派生材料 |
| 参数验证 | 长度、地址、算法 ID、缓冲区是否可信？ | HSM 对所有参数做边界、溢出、对齐和地址范围检查；共享缓冲区需防 TOCTOU |
| 重放与并发 | 命令是否可能被重放、乱序或重复执行？ | 对有副作用的命令使用序列号/会话状态；定义忙状态、超时、取消和复位语义 |
| eFuse 操作 | Host 是否能直接请求任意熔丝编程？ | 将可编程字段、次数、生命周期和授权条件限制在 HSM 策略内；关键操作需审计 |
| 故障处理 | HSM 复位、超时或错误时 Host 如何处理？ | 默认拒绝敏感操作；定义错误码、恢复和安全降级策略 |
| 数据搬运 | DMA 是否能修改 HSM 正在处理的共享缓冲区？ | 复制到 HSM 私有缓冲区或对共享缓冲区实施锁定/访问控制，并在使用前后校验 |

**关键原则**：Mailbox 是安全 API 的硬件承载通道，不自动构成安全边界。只有当调用者身份、命令权限、缓冲区所有权、密钥生命周期和错误处理都被定义后，HSM 服务才具备可评审的安全边界。

## 6. 本文档的证据等级与待核实项

为避免把产品宣传、平台配置和设计推断混写为芯片事实，建议本文所有结论使用以下标记：

| 标记 | 含义 | 可接受的证据 |
| :--- | :--- | :--- |
| \[官方文档\] | 厂商公开手册明确描述的功能 | 文档名称、版本、章节/页码、原文或图表编号 |
| \[芯片规格\] | 具体 SoC/CPU 配置明确支持的功能 | Datasheet、配置报告、IP 参数表、寄存器说明 |
| \[RTL 证据\] | 已从目标 RTL 实现确认 | 模块路径、信号/寄存器名称、关键逻辑位置 |
| \[设计推断\] | 根据已有能力提出的架构建议 | 写明推导前提、假设和未覆盖风险 |
| \[待验证\] | 尚无足够证据确认 | 明确需要的文档、源码、仿真或实测证据 |

本文档当前需要重点补齐以下证据。未完成核验前，不应将对应内容作为目标芯片既有能力：

| 内容 | 当前处理 | 必须补充的证据 |
| :--- | :--- | :--- |
| N300 的具体 ISA 字符串、PMP 项数、sMPU/TEE 配置 | \[待验证\] | 目标 N300 IP 版本的配置手册/CSR 说明 |
| ILM/DLM、ECC、I/D-Cache 的容量与属性 | \[待验证\] | 目标 SoC Memory Map、IP 配置和 ECC 说明 |
| Boot PIN `PAD_IOMUX_156`～`159` 与启动介质映射 | \[官方文档待补定位\] | EcoChip T0 对应版本手册章节/页码和引脚复用表 |
| eFuse CM/SM Group 编号、字段和权限 | \[官方文档待补定位\] | eFuse Map、字段定义、生命周期访问权限 |
| BROM 的签名、Hash、解密执行顺序 | \[官方文档待补定位\] | BootROM 手册中算法流程、错误处理和镜像格式章节 |
| `Plaint Check` 的确切语义 | \[待验证\] | 工具手册/BootROM 规格中对检查对象、算法、开关和失败动作的定义 |
| FRTDEC Region、CTR 输入、地址范围和权限 | \[官方文档待补定位\] | FRTDEC 寄存器说明、密钥/Nonce 派生和总线数据路径 |
| HSM BROM、NSBS、Host Reset 控制时序 | \[待验证\] | HSM 架构手册、复位树、Mailbox 规格或 RTL |
| RFC 3394/SM4 密钥封装的实际使用方式 | \[待验证\] | NSTools/固件协议说明、密钥格式和测试向量 |
| GD32VW553 AN260 的具体安全启动实现 | \[官方文档待补定位\] | AN260 对应版本、章节/页码及适用芯片型号 |
| MCUboot/wolfBoot 的目标 N300 移植状态 | \[待验证\] | 实际移植仓库、commit、配置文件、构建与启动测试记录 |

在证据补齐前，第 2 节中的 Nuclei 特性应理解为“现有资料所描述的参考模型”，不能直接表述为“目标 N300 芯片已经具备的功能”。

## 7. N300 三条路线的设计决策门槛

在选择路线前，至少需要完成以下架构决策：

1. **是否要求主 CPU 释放前完成验证？** 如果要求，单核 BootROM 方案必须证明复位入口和执行顺序能实现该目标；否则需要独立安全核或等效硬件状态机。
2. **是否要求运行期安全服务？** 如果需要密钥服务、受保护计数器或受控 Debug，应选择 Resident Secure Monitor 或 HSM，并定义调用接口和访问控制。
3. **是否允许外部 Flash XIP？** 若允许，必须独立解决镜像认证和运行期完整性；FRTDEC-CTR 仅解决在线解密，不能代替认证。
4. **是否存在非 CPU 总线 Master？** 只要 DMA 等 Master 能访问可信内存，就必须有 IOPMP/总线防火墙或等效保护。
5. **是否需要安全回退？** 若需要 A/B 更新，必须设计 Trial/Confirmed 状态、计数器提交顺序、掉电一致性和恢复路径。
6. **谁持有供应链密钥？** 必须明确芯片厂商、OEM、固件供应商的签名权限、委派链、撤销流程和生产烧录职责。

只有这些决策有明确答案，并且对应硬件能力有证据支撑，才能把“参考路线”升级为目标芯片的正式安全启动架构。

## 8. 参考资料（对应第 6 节待补齐定位）

| 资料 / 项目 | 用途与参考内容 | 版本 / 定位状态 |
| :--- | :--- | :--- |
| Nuclei N300 Series Databook / Product Brief | 核配置选项（PMP、TEE/sMPU、ILM/DLM、Cache、K/NICE 扩展） | \[待补目标 IP 版本与章节\] |
| Nuclei EcoChip T0 BootROM & Secure Boot Guide | 单核 BootROM 流程、eFuse CM/SM 分组、FRTDEC XIP 与 DFU 工具 | \[待补对应文档版本与页码\] |
| Nuclei HSM 安全子系统方案文档 / NSTools 手册 | HSM 架构、BROM + NSBS 两级流程、Mailbox 规格、RFC 3394/SM4 封装 | \[待补架构规格与寄存器版本\] |
| `Nuclei-Software/nuclei-sdk` | N300 启动汇编、链接脚本、ECLIC、PMP/sMPU 示例 | \[待补选定 commit / release\] |
| 兆易创新 GD32VW553 AN260 | 基于 N307 的量产级 Secure Boot（ROM + eFuse + MBL + 证书链） | \[待补文档版本与章节\] |
| `mcu-tools/mcuboot` / `wolfSSL/wolfBoot` | 开源 MCU 安全 Bootloader、imgtool、A/B 回滚与 RISC-V 移植参考 | \[待补实际移植 commit 与测试记录\] |

## 9. 待进一步研究的问题

本文是基于 N300 的参考设计，尚未针对某个具体 SoC 给出最终实现方案。后续设计按负责领域需要进一步回答：

### 9.1 硬件与 RTL 架构

* \[ \] Reset Vector、Boot ROM、OTP 和安全子系统之间如何建立不可绕过的信任链？
* \[ \] 可信 RAM 如何划分，CPU、DMA 和其他总线主设备如何通过 PMP/IOPMP 或总线防火墙做访问控制？
* \[ \] 多核系统如何保证验证期间其他核保持 Reset/Halt，不被干扰？
* \[ \] 防回滚计数器采用 OTP（位宽预算是否足够？）、片上 NVM 还是安全子系统？
* \[ \] FRTDEC XIP 路径中，签名/Hash 验证覆盖哪些地址范围，如何保证验证后代码未被替换？
* \[ \] 本文档列出的每项 Nuclei/SoC 功能是否已有具体文档页码、寄存器或 RTL 证据？

### 9.2 BootROM 与固件实现

* \[ \] ROM 阶段需要实现哪些密码学功能，哪些应放到第二阶段？
* \[ \] 固件更新失败时，如何保证旧镜像仍然可启动且计数器不被提前递增？
* \[ \] A/B 更新的 Trial、Confirmed、Rollback 和 Counter Commit 状态如何持久化并抵抗掉电？
* \[ \] 是否保留运行期 M-Mode Secure Monitor；若保留，谁拥有 M-Mode，U-Mode 如何调用安全服务？
* \[ \] Mailbox 是否具备调用者鉴权、命令权限、共享缓冲区保护、防重放和安全错误处理？
* \[ \] 是否需要 Measured Boot、远程证明，以及对应的 Boot State 初始化、完整性保护与读取接口？

### 9.3 密钥、量产与生命周期

* \[ \] ROTPK、HUK、镜像签名密钥分别由谁生成、保存和使用？是否需要支持多 ROTPK 槽位或委派证书？
* \[ \] Debug、量产烧录、返修和 RMA 生命周期如何管理（是否引入 Authenticated Debug）？

这些问题应结合目标 SoC 的 RTL、启动 ROM、SDK 和安全需求逐项确认，不能仅凭参考模型或通用核资料推断具体芯片已经具备相应能力。

## 相关 Wiki

* [《Arm Platform Security Boot Guide（DEN 0072）原理概要》](https://www.google.com/search?q=.%2F01-Arm-Platform-Security-Boot-Principles.md)：安全目标、威胁模型和 PSG 参考架构。
* [《RISC-V Secure Boot 架构与 Arm PSG 机制映射》](https://www.google.com/search?q=.%2F02-RISC-V-Secure-Boot-Architecture-Mapping.md)：RISC-V CPU/SoC 安全机制映射。
* [《N300 Secure Boot 设计参考》](https://www.google.com/search?q=.%2F03-N300-Secure-Boot-Design-Reference.md)：Nuclei N300 参考模型及落地设计。