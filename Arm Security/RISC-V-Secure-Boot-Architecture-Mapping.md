# RISC-V Secure Boot 架构与 Arm PSG 机制映射

> - **文档类型**：技术 Wiki
> - **状态**：Draft
> - **版本**：v0.6
> - **专题类型**：SoC 安全架构
> - **分析基线**：Arm Platform Security Boot Guide（DEN 0072）v1.1 Release 0
> - **适用范围**：RISC-V MCU / SoC 的可信启动架构设计
> - **重要说明**：本文区分已 ratify 的 RISC-V 架构机制、独立工作组规范/草案、SoC 集成要求和设计建议。

## Change History

| 版本 | 日期 | 修改内容 |
| :---- | :---- | :---- |
| Draft v0.1 | 2026-12-11 | 从 Arm PSG 总 Wiki 拆分，建立 RISC-V 与 Arm 安全启动机制的初步映射。 |
| Draft v0.2 | 2026-12-11 | 扩展为独立专题；新增信任根、特权级与安全域、PMP/IOPMP、启动架构、Debug 生命周期、SoC 端到端设计六个机制分析章节。 |
| Draft v0.3 | 2026-12-11 | 深化 Smepmp 权限规则与配置示例；补充启动早期保护时序、DMA/Monitor/Debug 攻击案例、Debug 访问路径；重构系统集成章节。 |
| Draft v0.4 | 2026-12-11 | 修正 Smepmp MML 权限表；细化 MML/MMWP/RLB 的 sticky/lock 语义与初始化风险；补充镜像复制至执行的 DMA 保护窗口；区分 ROTPK/HUK；澄清未实现 Debug Authentication 时的行为；增加 IOPMP 访问路径设计问题和安全验证矩阵；合并启动时序与实施顺序。 |
| Draft v0.5 | 2026-12-11 | 修正 Shared Buffer 的 Smepmp 权限表达；增加 6 个 PMP entry 的 NAPOT 地址编码与 `pmpcfg` byte 示例；区分 Hart 特权级与 SoC 总线 Master，细化 NPU/DMA 请求源；补充 Boot ROM→Stage 1 安全交接；拆分 Debug 未授权介入与已认证但生命周期未授权两类场景；拆分设备侧与发布者侧信任资产。 |
| Draft v0.6 | 2026-12-11 | 修正第 3.3.6 节 LaTeX 公式分隔符（`\(...\)` / `\[...\]` 改为标准 `$...$` / `$$...$$`），确保通用 Markdown 渲染器正常显示 |

## 1. 文档目的与范围

本文回答一个核心问题：

**在 RISC-V SoC 中，如何组合 CPU 特权机制、物理内存保护、I/O 访问控制、不可变启动代码、密钥存储和 Debug 生命周期管理，建立一条不可被非可信软件绕过的安全启动链？**

Arm Platform Security Boot Guide（PSG）提供了可信启动的安全目标和参考架构。它强调不可变信任起点、逐级镜像认证、可信内存、并发/DMA 保护、防回滚、密钥管理和安全更新。本文将这些安全目标映射到 RISC-V 平台可采用的机制。

本文不声称 RISC-V ISA 定义了一套统一的 Secure Boot 启动流程。RISC-V 的特权 ISA、PMP、Debug 等规范定义了处理器架构机制；SoC 的 Reset Vector、Boot ROM、OTP/eFuse、镜像格式、签名验证、回滚策略和固件更新流程仍需由平台设计定义。

### 1.1 本文包含的六个机制专题

| 章节 | 机制专题 | 需要回答的问题 |
| :---- | :---- | :---- |
| 第 2 章 | RISC-V 信任根与启动信任链 | Reset 后如何确保执行不可变代码？谁验证第一阶段镜像？ |
| 第 3 章 | 特权级与安全执行域 | M/S/U 是什么关系？M-Mode + PMP 是否等价于 Arm Secure World？ |
| 第 4 章 | PMP 与 IOPMP | CPU 和 DMA 的访问如何分别受控？两种保护如何组合？ |
| 第 5 章 | 单核与独立安全核启动架构 | 谁负责验签？主 CPU 何时释放？两种架构的安全边界是什么？ |
| 第 6 章 | Debug 生命周期安全 | 如何防止 Debug Module 从复位入口绕过安全启动？ |
| 第 7 章 | 完整 RISC-V Secure Boot SoC 设计 | 如何把上述机制组合成可评审的系统架构？ |

### 1.2 证据等级

本文使用以下标记，避免将设计建议写成规范要求：

| 标记 | 含义 |
| :---- | :---- |
| **[Ratified ISA]** | RISC-V International 已 ratify 的 ISA/架构规范定义 |
| **[工作组规范]** | RISC-V 工作组发布的规范版本；需注明版本及其 ratification 状态 |
| **[平台实现]** | 由具体 SoC、CPU IP 或安全子系统实现，不能从 ISA 自动推导 |
| **[设计建议]** | 为满足安全目标而提出的架构建议 |
| **[待验证]** | 需要目标芯片手册、IP 配置、RTL 或实测证据 |

## 2. RISC-V 信任根与启动信任链

### 2.1 为什么需要硬件信任根？

安全启动首先需要回答：CPU 复位后执行的第一段代码，为什么值得信任？

如果 Reset 后 CPU 可以从可被外部接口任意改写的 Flash 地址直接执行代码，那么攻击者就可能在安全验证开始之前替换启动程序。后续再完善的验签流程，也无法弥补信任链起点已被绕过的问题。

因此，平台必须建立一个不可被普通软件替换的初始执行环境。常见实现是：

- Reset Vector 由 SoC 硬件固定或受保护地指向片上 Boot ROM；
- Boot ROM 代码在量产后不可被普通软件改写；
- Boot ROM 能访问必要的根密钥标识、OTP/eFuse、安全计数器和启动介质；
- Boot ROM 在验证下一阶段镜像之前，不将控制权交给该镜像。

**[平台实现]** RISC-V 特权架构规定处理器执行模式和控制状态寄存器，但具体 SoC 的 Reset Vector 地址、Boot ROM 映射和启动介质选择不由 RISC-V ISA 统一规定。

### 2.2 信任根由哪些部分构成？

信任根不是单独一把公钥，而是启动初期能够可信执行、验证镜像并保护初始安全资产的一组硬件和软件能力。需要区分**设备侧信任资产**与**发布者侧签名资产**：两者参与同一条信任链，但不应存放在同一个安全边界内。

#### 2.2.1 设备侧信任资产

| 组成 | 作用 | 常见实现 |
| :---- | :---- | :---- |
| 不可变启动代码 | 建立最初的执行信任 | Mask ROM，或受硬件写保护的等效区域 |
| ROTPK / 根公钥 Hash | 非对称公钥或其摘要；用于验证第一阶段镜像签名或委派证书 | OTP/eFuse、ROM 常量、安全存储中的公钥/摘要 |
| HUK（Hardware Unique Key） | 设备唯一秘密；用于派生设备绑定密钥或封装设备数据，不是镜像签名验证公钥 | PUF 派生密钥、OTP 派生材料或安全密钥槽 |
| Device Encryption Key | 由 HUK 或其他根秘密派生/封装的对称密钥，用于设备数据加密 | 安全密钥槽或受保护密钥管理单元 |
| 可信工作内存 | 保存待验证镜像和临时认证数据 | 受保护片上 SRAM |
| 生命周期状态 | 区分开发、量产、RMA 等安全状态 | OTP/eFuse、安全状态寄存器 |
| 防回滚状态 | 阻止旧版本合法镜像重新执行 | 单调计数器、受保护 NVM、OTP |

#### 2.2.2 发布者侧签名资产

| 组成 | 作用 | 常见实现 |
| :---- | :---- | :---- |
| Firmware Signing Private Key | 签署固件/证书的私钥 | 受控签名系统、HSM；不应明文写入普通设备 |
| 签名证书链 / Key Manifest | 将镜像签名公钥与受信任根关联，并支持密钥委派、轮换或撤销 | 离线根密钥、发布签名服务、受控证书/密钥清单 |

**边界说明：**

- ROTPK（或其 Hash）保存在设备侧，作为验证签名链的信任锚；对应签名私钥由发布者侧保管。
- HUK 是设备侧秘密，通常用于密钥派生或封装，不替代 ROTPK 验签。
- Device Encryption Key 可以由 HUK 派生或封装，但具体派生算法、用途分离、轮换和生命周期策略由平台定义。
- 设备可以保存签名公钥或其 Hash，不应因此推导出设备需要保存固件签名私钥。

### 2.3 逐级验证如何建立 Chain of Trust？

每个启动阶段只应执行已经通过授权和完整性验证的下一阶段镜像。信任沿控制权转移方向逐级传递。

```mermaid
flowchart TD
    A["SoC Reset"] --> B["不可变 Boot ROM"]
    B --> C["读取受保护的 Root Key / Key Hash"]
    C --> D["加载 Stage 1 到可信 RAM"]
    D --> E["验证 Manifest、签名、镜像 Hash、设备标识和版本"]
    E --> F{"验证通过？"}
    F -->|否| G["拒绝执行 / 安全恢复"]
    F -->|是| H["跳转到 Stage 1"]
    H --> I["Stage 1 验证下一阶段镜像"]
    I --> J{"验证通过？"}
    J -->|否| G
    J -->|是| K["启动可信固件 / Monitor / OS"]
```

**节点解释：**

- `SoC Reset`：芯片复位，硬件决定处理器的初始执行地址和安全状态。
- `不可变 Boot ROM`：第一个可信执行的软件组件，负责读取根密钥标识并验证下一阶段。
- `可信 RAM`：用于保存最终将要执行的镜像，避免验证外部存储内容后又从外部存储重新取指。
- `Manifest / 签名 / Hash / 设备标识 / 版本`：分别用于描述镜像、验证签发者、验证内容完整性、约束目标设备和执行防回滚策略。
- `Stage 1`：通过 Boot ROM 验证后获得执行权，并负责后续镜像验证。

**边解释：**

- Reset 到 Boot ROM：硬件控制流转移，必须保证启动入口不能被普通软件或外部启动介质绕过。
- Boot ROM 到可信 RAM：从启动介质读取镜像；此时数据仍然是不可信输入。
- 可信 RAM 到验证：对实际将要执行的 RAM 内容进行认证。
- 验证通过到 Stage 1：只有成功验证的镜像才能获得控制权。
- 验证失败到恢复：恢复镜像仍必须执行同样的认证和防回滚检查，Recovery 接口本身不是信任根。

### 2.4 为什么要先复制到可信 RAM，再验证？

假设固件保存在外部 SPI Flash：

1. CPU 直接从 Flash 读取镜像并计算 Hash。
2. Hash 与签名验证通过。
3. CPU 随后从 Flash XIP 执行。
4. 如果攻击者能在验证后修改 Flash，CPU 实际执行的内容就可能与验证时的内容不同。

这属于验证与使用之间的 TOCTOU 风险。

更稳妥的方式不是简单地“先复制、后验签”，而是先建立可信工作区的访问边界，再完成复制和验证：

1. 在复制前，先限制 DMA、其他 Hart、Debug 和其他总线 Master 对目标可信 RAM 的非授权访问；若需要 DMA 搬运，只开放限定 Master、限定源/目的地址和长度。
2. 将镜像复制到可信 RAM。复制过程中，保护策略必须已经生效，不能让另一个 Master 并发改写目标缓冲区。
3. 对可信 RAM 中最终将要执行的完整镜像内容计算 Hash 并验证签名、Manifest、目标平台、加载地址、入口地址和版本。
4. 验证期间及验证通过后，持续阻止非授权 Master 修改镜像；不能只在验签结束后才启用保护。
5. 从同一份已验证且持续受保护的 RAM 内容执行。

**关键点：** 保护窗口必须覆盖“复制开始之前 → 复制期间 → Hash/签名验证期间 → 跳转执行之前”。如果先复制后配置 IOPMP，那么复制和验签期间仍可能存在 DMA 篡改窗口。

如果采用 XIP，则必须另行证明验证覆盖范围、Flash 写保护、总线访问控制、缓存行为和运行期间完整性保护能够闭合风险。在线解密不等于镜像认证。

加载器还必须验证镜像元数据与实际加载行为一致：目标 SoC/芯片版本、镜像长度、加载地址范围、入口地址、段权限、重定位信息（若有）和防回滚版本均应纳入策略。签名有效只说明被签名的数据来自授权签发者且未被修改，不自动证明该镜像适合当前设备或加载地址安全。DMA 并发篡改过程见第 7.6 节案例 A。

### 2.5 RISC-V 规范与平台责任边界

| 能力 | RISC-V ISA 是否统一规定 | 平台仍需实现的内容 |
| :---- | :---- | :---- |
| M/S/U 特权级 | 是，具体支持组合取决于实现 | 选择启动时使用的特权级及软件安全策略 |
| PMP | 可选架构机制 | 是否实现、PMP 项数、粒度、启动配置 |
| Smepmp | 独立标准扩展，是否实现取决于核 | 启用策略、CSR 锁定和区域配置 |
| IOPMP | 独立 I/O 保护规范/工作组成果，需核实版本状态 | 集成位置、Master 身份、规则配置和故障处理 |
| Reset Vector / Boot ROM | 不定义统一 SoC 启动实现 | 固定入口、ROM 内容、启动模式和复位控制 |
| ROTPK / OTP / HUK | 不由通用 ISA 自动提供 | 根密钥注入、访问控制、密钥派生与生命周期 |
| 镜像格式和签名策略 | 不定义统一 Secure Boot 镜像格式 | Manifest、签名算法、证书链、版本策略 |
| 安全更新 | 不定义完整 SoC 更新状态机 | A/B、试启动、确认、回滚和恢复 |

## 3. RISC-V 特权级与安全执行域

### 3.1 M-Mode、S-Mode、U-Mode 分别是什么？

RISC-V 特权级定义软件执行时可使用的架构权限。它们不是天然的安全世界划分。

| 模式 | 典型运行软件 | 主要职责 |
| :---- | :---- | :---- |
| M-Mode | Boot ROM、Machine-mode Firmware、可信 Monitor | 最底层平台管理、异常处理、启动配置和特权控制 |
| S-Mode | OS Kernel、Supervisor 软件 | 操作系统内核和系统资源管理 |
| U-Mode | 用户应用、受限服务 | 运行权限受限的应用程序 |

M-Mode 是 RISC-V 必须提供的特权级。S-Mode 和 U-Mode 是否实现取决于处理器配置。简单 MCU 可以只有 M-Mode，或采用 M/U 两级；运行完整 OS 的平台通常采用 M/S/U。

**关键区别：特权级回答“软件拥有多少架构权限”，安全域回答“哪些软件和硬件资源属于同一个信任边界”。两者相关，但不是同一个概念。**

### 3.2 为什么 M-Mode + PMP 不等于 Arm Secure World？

Arm TrustZone 将系统划分为 Secure 与 Non-secure 状态，并要求处理器、互连和系统资源共同识别安全状态。

RISC-V 的 M/S/U 则是特权层次。M-Mode 通常拥有最高权限，并可通过 PMP 限制较低特权级访问物理内存；但这并不自动形成一个与 TrustZone Secure World 等价的安全域。

例如：

- M-Mode 中的 Boot ROM 和可信 Monitor 可以属于可信软件。
- M-Mode 中的其他可更新固件也可能具有很高权限。
- 如果非可信代码仍运行在 M-Mode，普通 PMP 配置未必能阻止它访问所有资源。
- DMA 等非 Hart 主设备不受该 Hart 的 PMP 自动约束。

因此，若采用 M-Mode Monitor 作为安全服务主体，应保证 M-Mode 的可信代码边界明确，并通过 Smepmp 等机制限制其对低信任资源的访问，或采用独立安全核/额外硬件隔离。

### 3.3 PMP 与 Smepmp 在安全域中的作用

#### 3.3.1 普通 PMP 的限制

普通 PMP 的规则由 `pmpcfg[i]` 与 `pmpaddr[i]` 组成，匹配物理地址范围并规定 R/W/X 权限。对低特权级 S/U 访问，匹配规则用于限制访问；但在没有 Smepmp 时，M-Mode 对未锁定 PMP 区域通常仍具有绕过权限检查的能力。

因此，普通 PMP 很适合限制 OS/应用等低特权级软件，却不能单独建立“可信 M-Mode Monitor 与不可信 M-Mode 软件”之间的隔离。

另一个容易忽略的风险是反向攻击：即使低特权级软件不能直接读写 Monitor 内存，攻击者仍可能通过共享缓冲区、指针或长度参数影响 Monitor，使 Monitor 读取或执行由低特权级控制的数据。Smepmp 的威胁模型明确包含这种“低特权级篡改数据，再诱导高特权级使用”的情况。

#### 3.3.2 Smepmp 增加了什么？

**[Ratified ISA：Smepmp 1.0]** Smepmp 在 `mseccfg` 中增加三个关键控制字段：

| 字段 | 作用 | 安全设计含义 |
| :---- | :---- | :---- |
| `MML` | 启用 Machine-Mode Lockdown 规则，改变 PMP `L/R/W/X` 组合对 M-Mode 与 S/U-Mode 的权限解释 | 可以表达仅允许 M-Mode、仅允许 S/U、共享数据/代码等更细粒度区域 |
| `MMWP` | 启用 Machine-Mode Allowlist Policy；对没有匹配 PMP 规则的 M-Mode 访问采用拒绝策略 | 将 M-Mode 从默认宽松访问转为显式白名单策略 |
| `RLB` | Rule Locking Bypass，控制 PMP 规则锁定绕过能力 | 影响锁定规则能否被重新配置；必须在安全初始化后按规范要求关闭/锁定 |

Smepmp 不是一个自动生成安全域的硬件隔离器。它提供更强的 PMP 权限表达能力，具体安全性仍取决于规则配置、规则优先级、区域覆盖、配置时机和复位默认值。

#### 3.3.3 MML=1 时的权限规则

当 `mseccfg.MML=1` 时，PMP 的 `L/R/W/X` 组合采用 Smepmp 定义的权限表。以下列出与安全域设计最相关的组合（`L` 为 `pmpcfg` 锁定位）：

| L | R | W | X | M-Mode 权限 | S/U-Mode 权限 | 典型用途 |
|---:|---:|---:|---:|---|---|---|
| 0 | 0 | 0 | 0 | 不可访问 | 不可访问 | 保留/封锁区域 |
| 0 | 0 | 0 | 1 | Access Fault | Execute-only | 仅供低特权级执行的代码 |
| 0 | 0 | 1 | 0 | Read/Write | Read-only | M-Mode 可更新、S/U 只读的数据 |
| 0 | 0 | 1 | 1 | Read/Write | Read/Write | Shared Data：M 与 S/U 均可读写，但不可执行 |
| 0 | 1 | 0 | 0 | Access Fault | Read-only | 低特权级只读区域 |
| 0 | 1 | 0 | 1 | Access Fault | Read/Execute | 低特权级只读执行区域 |
| 0 | 1 | 1 | 0 | Access Fault | Read/Write | 低特权级数据区域 |
| 0 | 1 | 1 | 1 | Access Fault | Read/Write/Execute | 低特权级通用区域 |
| 1 | 0 | 0 | 0 | Locked：不可访问 | Locked：不可访问 | 锁定封锁区域 |
| 1 | 0 | 0 | 1 | Locked：Execute-only | 低特权级不可访问 | M-Mode 专用执行区域 |
| 1 | 0 | 1 | 0 | Locked：共享代码规则，M-Mode 与 S/U 均仅可执行 | Locked：仅执行 | 受保护共享代码 |
| 1 | 0 | 1 | 1 | Locked：M-Mode R/X | Locked：S/U 仅 X | 可信代码对低特权级只开放执行 |
| 1 | 1 | 0 | 0 | Locked：Read-only | Locked：不可访问 | M-Mode 只读数据 |
| 1 | 1 | 0 | 1 | Locked：Read/Execute | Locked：不可访问 | M-Mode 只读执行区 |
| 1 | 1 | 1 | 0 | Locked：Read/Write | Locked：不可访问 | M-Mode 私有数据 |
| 1 | 1 | 1 | 1 | Locked：Read-only | Locked：Read-only | 共享只读数据 |

**阅读注意：** 表中“Locked”表示规则锁定后，在 PMP reset 前不能按普通方式移除或修改；`RLB` 的状态会影响锁定规则的可修改性。实际配置必须以目标实现所支持的 Smepmp 版本及规范规则为准。表格是权限语义摘要，不替代规范中的完整匹配、优先级和异常规则。

**特别注意 `X` 位的语义变化：** 在 `MML=1` 的 Shared Data 编码（`L=0, R=0, W=1`）中，`X=0` 表示 S/U 只读，`X=1` 表示 S/U 可读写；这里的 `X` 不表示该 Shared Data 区域可执行。Smepmp 正是通过重新解释 `RWX` 编码，避免共享数据区域同时获得执行权限。不要把 `pmpcfg.X=1` 在所有 MML 编码中都直接理解为普通的 Execute 权限。

#### 3.3.4 一个具体的安全内存划分示例

下面给出一个用于解释 Smepmp 权限表达能力的示例。它假设 CPU 实现 Smepmp 1.0、至少有 6 个可用 PMP entry、PMP 粒度不大于 16 KiB，并且 Stage 1 在完成运行期隔离前仍以 M-Mode 执行。它不是任何具体芯片的地址图。

| 区域 | 物理地址范围 | MML=1 时的规则目标 | 对应 `L/R/W/X` | M-Mode | S/U-Mode |
| :---- | :---- | :---- | :----: | :---- | :---- |
| Boot ROM | `0x0000_0000–0x0000_7FFF` | M-Mode-only RX | `1/1/0/1` | R/X | 禁止 |
| Monitor Code | `0x2000_0000–0x2000_3FFF` | M-Mode-only RX | `1/1/0/1` | R/X | 禁止 |
| Monitor Private Data | `0x2000_4000–0x2000_7FFF` | M-Mode-only RW | `1/1/1/0` | R/W | 禁止 |
| Shared Buffer | `0x2000_8000–0x2000_BFFF` | Shared Data | `0/0/1/1` | R/W | R/W |
| OS Data RAM | `0x2000_C000–0x2000_FFFF` | S/U-mode-only RW | `0/1/1/0` | 禁止 | R/W |
| Stage 1 Code | `0x2001_0000–0x2001_3FFF` | M-Mode-only RX | `1/1/0/1` | R/X | 禁止 |

**Shared Buffer 的权限边界必须说清楚：**

`Shared Buffer` 使用 `L/R/W/X=0/0/1/1`，在 MML=1 时表示 M-Mode 与 S/U-Mode 均可读写，且该规则不授予执行权限。它不能表达“只允许 S/U 写、M-Mode 只读”这种不对称权限。Monitor 因此必须把它当作不可信输入：复制到私有缓冲区后再校验长度、偏移、结构和调用权限；不能把共享缓冲区中的指针或内容直接当作可信数据。若平台需要硬件级的单向/不对称共享权限，应另行设计内存窗口、总线防火墙或受控复制接口，不能声称上述 PMP 编码已经实现该策略。

设计时还要注意：

- `Monitor Private Data` 使用 M-Mode-only RW，且 X=0，防止该区域被当作代码执行。
- `OS Data RAM` 使用 S/U-mode-only RW；M-Mode 访问会被拒绝。Monitor 若需处理 OS 提供的数据，应通过明确设计的受控访问路径，而不是假设 M-Mode 可直接访问。
- 本示例没有列出 OS 可执行代码、MMIO、OTP/密钥控制器、异常栈、启动设备寄存器和恢复区。若启用 MMWP，这些必需的 M-Mode 访问必须另有匹配规则；未列出的区域不能默认仍可访问。
- PMP 只约束 Hart 的物理访问。DMA/NPU/Debug SBA 等非 Hart Master 仍需由 IOPMP 或 SoC 防火墙约束。

#### 3.3.5 MML/MMWP/RLB 的锁定语义与启动配置

Smepmp 的三个字段不是普通的运行期策略开关。它们的可写性和生效后果不同，不能把它们当作可随时切换的配置位。

| 字段 | 规范语义 | 对启动配置的影响 |
| :---- | :---- | :---- |
| `MML` | Sticky：置 1 后，直到 PMP reset 前不能清零；改变 `pmpcfg.L` 的解释方式 | 写入前必须完成权限表设计；置位后现有 PMP 规则按 MML 语义解释 |
| `MMWP` | Sticky：置 1 后，直到 PMP reset 前不能清零；未匹配 PMP 规则的 M-Mode 访问从默认允许变为拒绝 | 必须确保 Boot ROM 后续取指、栈、数据、异常入口和必要 MMIO 都有匹配规则 |
| `RLB` | 当为 1 时允许修改已锁定 PMP 规则；当为 0 且存在任一 `L=1` 的规则/项（包括 A=OFF 的项）时，RLB 保持为 0，直到 PMP reset | 可在启动配置阶段作为临时规则编辑能力；正常运行阶段不应长期保持为 1 |

**为什么设置 MML 后可能立即无法继续执行？**

MML 会重新解释 `pmpcfg.L/R/W/X`。设置 MML 前，某条 PMP 规则可能只是普通的 S/U 限制；设置后，同一组位可能变成 M-Mode-only、S/U-only 或 Shared Region。若当前 PC 所在区域在新语义下不允许 M-Mode 取指，下一次取指就可能触发 Instruction Access Fault。

MMWP 也有类似的启动风险：置位后，M-Mode 对没有匹配 PMP 规则的区域不再默认放行。Boot ROM 的代码、栈、数据、异常向量、必要外设寄存器和后续启动镜像都必须处于明确允许的区域。

#### 推荐的配置规划流程

以下是设计规划顺序，不是对所有 CPU/内存布局都适用的固定 CSR 写入脚本。最终顺序必须根据 PMP 项数、地址匹配方式、当前执行地址和目标核实现验证。

1. **确认实现能力。** 通过目标 CPU 文档、已知平台配置或安全启动固件约定确认 PMP 项数、粒度、Smepmp 支持情况和 `mseccfg` 初始状态。不能仅靠读取一个尚未被 Boot ROM 设置的 `mseccfg` 位来可靠探测 Smepmp，因为这些字段具有锁定语义。
2. **建立完整的访问清单。** 列出 Boot ROM、启动栈、异常入口、可信 SRAM、镜像缓冲区、MMIO、OTP/密钥接口和恢复路径；为每个区域确定 M/S/U 的 R/W/X 需求。
3. **先设计规则，再决定置位时机。** 为每个 PMP entry 确定 `pmpaddr[]`、A 模式（TOR/NA4/NAPOT）、`L/R/W/X`，并检查 TOR 相邻项、规则优先级、重叠区域及 PMP 项数量是否足够。
4. **确保切换瞬间可继续执行。** 在设置 MML 前，确认当前 PC、下一段代码、栈、数据和异常路径在切换后的权限语义下仍可访问；设置 MMWP 前，确认所有必要 M-Mode 访问均有匹配规则。
5. **规划 RLB 的临时窗口。** 如果配置过程需要在设置 MML 后继续修改带 `L=1` 的规则，必须明确是否需要暂时保持 `RLB=1`。一旦 `RLB=0` 且存在 `L=1` 项，后续不能再通过普通 CSR 写入恢复 RLB，直到 PMP reset。不得把 RLB=1 留作正常运行期的常态。
6. **设置 MML/MMWP 并验证。** 这些位一旦置 1 就不能在本次 PMP 生命周期中清零。写入前应完成设计审查；写入后应对关键区域进行实际访问正反例测试，并确认启动代码仍能执行。
7. **最后关闭规则锁定绕过并交接。** 在所有规则配置完成后，按规范和平台策略清除 RLB；随后验证锁定项不能被修改，并把最终配置状态和能力信息交接给下一阶段固件。
8. **对每个 Hart 单独处理。** PMP/Smepmp 是 Hart 本地访问控制机制。多 Hart 系统必须确保每个 Hart 在释放执行非可信代码前完成等效配置；不能只配置 Boot Hart 就假定其他 Hart 自动继承。

#### 配置审查必须覆盖的访问点

| 当前执行/访问对象 | 设置 MML/MMWP 前必须确认的条件 |
| :---- | :---- |
| 当前 PC 与下一段 Boot ROM | 切换后 M-Mode 仍有取指权限 |
| Boot ROM 栈和全局数据 | 切换后 M-Mode 仍有读写权限 |
| Trap Vector 与异常处理栈 | 访问异常时不会因保护配置形成不可恢复的二次故障 |
| OTP / Root Key / Lifecycle MMIO | 有明确的 M-Mode 访问规则，且访问主体符合最小权限 |
| 镜像加载目标 SRAM | Boot ROM 可写；非授权 Master 的写入另由 IOPMP/防火墙阻止 |
| Stage 1 入口 | 验证通过后允许 M-Mode 取指，且执行内容不会被 DMA 等 Master 修改 |

**规范边界：** Smepmp 规范规定字段语义和权限规则，并没有替具体 SoC 给出通用的 `pmpaddr[]`/`pmpcfg[]` 数值序列。上表是启动固件设计检查项，不是规范强制寄存器编程顺序。

#### 3.3.6 一个可复算的 PMP/Smepmp NAPOT 配置示例

本例把上一节的 6 个区域映射到 6 个 PMP entry。目的是展示地址编码和权限字节如何从区域定义得到，不是可直接复制到任意 SoC 的初始化代码。

**NAPOT 地址编码：**

对大小为 $2^N$ 字节、且按该大小对齐的区域：

$$
pmpaddr = (base >> 2) \;|\; ((size >> 3)-1)
$$

该式适用于本例的 16 KiB/32 KiB NAPOT 区域。实现的 PMP grain、物理地址宽度和 WARL 行为仍需核实。

| Entry | 区域 | Base | Size | `pmpaddr[i]` | `A` | `L/R/W/X` | `pmpcfg` byte |
|---:|---|---:|---:|---:|---:|---:|---:|
| 0 | Boot ROM | `0x0000_0000` | 32 KiB | `0x00000FFF` | NAPOT (`11b`) | `1/1/0/1` | `0x9D` |
| 1 | Monitor Code | `0x2000_0000` | 16 KiB | `0x080007FF` | NAPOT (`11b`) | `1/1/0/1` | `0x9D` |
| 2 | Monitor Private Data | `0x2000_4000` | 16 KiB | `0x080017FF` | NAPOT (`11b`) | `1/1/1/0` | `0x9B` |
| 3 | Stage 1 Code | `0x2001_0000` | 16 KiB | `0x080047FF` | NAPOT (`11b`) | `1/1/0/1` | `0x9D` |
| 4 | Shared Buffer | `0x2000_8000` | 16 KiB | `0x080027FF` | NAPOT (`11b`) | `0/0/1/1` | `0x1E` |
| 5 | OS Data RAM | `0x2000_C000` | 16 KiB | `0x080037FF` | NAPOT (`11b`) | `0/1/1/0` | `0x1B` |

**为什么 Entry 0–3 放在 Entry 4–5 前面？**

PMP 对重叠匹配规则按 entry 优先级处理，较低编号的 entry 优先级更高。Smepmp 规范建议 Locked 规则排在 Non-Locked 规则之前。本例先放置 `L=1` 的 M-Mode-only 规则，再放置 `L=0` 的 Shared / S/U-only 规则。上述区域彼此不重叠，因此优先级不会改变本例的正常匹配结果，但排序仍遵循规范建议。

**`pmpcfg` byte 如何得到？**

`pmpcfg` byte 的位定义为：

```text
bit 7       bit 6:5    bit 4:3    bit 2    bit 1    bit 0
L           reserved   A          X        W        R
```

因此：

- `0x9D = 1001_1101b`：`L=1, A=NAPOT, X=1, W=0, R=1`。在 MML=1 下是 M-Mode-only RX。
- `0x9B = 1001_1011b`：`L=1, A=NAPOT, X=0, W=1, R=1`。在 MML=1 下是 M-Mode-only RW。
- `0x1E = 0001_1110b`：`L=0, A=NAPOT, X=1, W=1, R=0`。在 MML=1 下是 Shared Data，M/S/U 均 RW、不可执行。
- `0x1B = 0001_1011b`：`L=0, A=NAPOT, X=0, W=1, R=1`。在 MML=1 下是 S/U-only RW，M-Mode 被拒绝。

**初始化阶段划分：**

1. 在 MML 尚未置位时，先写入本例所有 `pmpaddr[0..5]`。对 Entry 0–3，预先写入 `L=1` 的传统 PMP RX/RW 规则；此时这些 Locked 规则按普通 PMP 语义生效，因此必须保证当前 Boot ROM 的执行和数据访问仍被允许。
2. 在确认当前 PC、栈、异常入口和必要 MMIO 在切换后仍可访问后，设置 `mseccfg.MML=1` 与 `mseccfg.MMWP=1`。两者均为 sticky；该动作会改变 Locked 规则的权限解释，并将未匹配的 M-Mode 访问改为拒绝。
3. MML 置位后，再写入 Entry 4 的 Shared Data 规则和 Entry 5 的 S/U-only 数据规则。它们不授予执行权限，因此不属于“新增可执行 M-Mode/Locked Shared 规则”的受限情形。
4. 本例没有依赖 `RLB`：不设置它，保持为 0。若具体启动方案确实需要在 MML 后新增 M-Mode-only 或 Locked Shared 可执行规则，则必须单独评估 RLB 的临时使用窗口；不得将 RLB 留在正常运行状态。
5. 在释放 S/U 软件前，对每个区域执行 M/S/U 读、写、取指正反例；同时检查未匹配地址在 MMWP=1 时被拒绝。

**RV32 与 RV64 的差异：**

表中列出的是每个 entry 的 `pmpaddr` 值和单个 `pmpcfg` byte，不是打包后的 CSR 常量。RV32 与 RV64 的 `pmpcfg` CSR 打包方式不同：RV32 通常每个 `pmpcfg` CSR 包含 4 个 entry byte；RV64 的 `pmpcfg` CSR 包含 8 个 entry byte，且 CSR 编号布局不同。软件应按当前 XLEN 和规范定义的 CSR 布局逐项组装，不能把 RV32 的 `pmpcfg0/1` 常量直接搬到 RV64。`pmpaddr` 还必须符合实现的物理地址宽度和 WARL 约束。

**配置示例的限制：** 本例没有提供真实平台的 PMP reset 值、PMP grain、PMP entry 数、CSR 实现清单、MMIO 地址图或总线 Master 清单。因此，它只能用于说明地址编码与权限映射；不能据此宣称某个具体 CPU/SoC 已经支持或通过了该配置。

#### 3.3.7 PMP/Smepmp 仍然不能解决什么？

- 不保护 DMA、NPU、USB 等非 Hart Master；需要 IOPMP 或等效 SoC 访问控制。
- 不自动防止 Monitor 对共享缓冲区的 TOCTOU；软件仍需复制、校验并管理缓冲区所有权。
- 不自动保护密钥免受 Debug、测试端口或其他总线旁路访问。
- 不自动保证多个 Hart 的 PMP 配置一致；每个 Hart 的规则与安全初始化时序都必须单独管理。
- 不替代互连、SRAM 控制器、外设防火墙和复位控制器的安全设计。

### 3.4 Resident Secure Monitor 的软件模型

如果产品需要在启动后继续提供密钥服务、防回滚计数器访问或安全调试授权，可以保留受保护的 M-Mode Monitor。

```mermaid
flowchart TD
    A["M-Mode Secure Monitor"] --> B["安全服务入口"]
    B --> C["参数校验 / 调用者策略检查"]
    C --> D["密钥服务"]
    C --> E["安全计数器服务"]
    C --> F["生命周期 / Debug 策略"]
    G["S-Mode OS"] --> H["受控调用（如 SBI/平台 ABI）"]
    I["U-Mode Application"] --> J["系统调用 / OS 服务"]
    J --> G
    H --> B
```

**图中关系：**

- U-Mode 应用通常先通过系统调用进入 OS，由 OS 再按平台定义调用更高特权服务。
- S-Mode OS 可以通过 SBI 或平台定义的受控 ABI 请求 M-Mode 服务。
- M-Mode Monitor 负责检查调用者权限、参数、缓冲区范围和操作策略。
- 私钥和长期设备秘密应尽量留在 Monitor 或安全硬件内部，不应通过接口以明文返回普通软件。

ECALL 只是触发特权调用/陷入的机制，不自动提供认证、参数安全或服务授权。安全服务接口必须自行定义调用者身份、参数校验、并发控制、错误处理和审计策略。

### 3.5 SPMP 与 Supervisor Domains：需要关注但不能混为基础能力

RISC-V 生态还在发展更细粒度的 Supervisor 域隔离机制，例如 SPMP、Supervisor Domains 和相关内存保护表机制。

这些机制的目标是进一步隔离 S-Mode 软件组件，避免所有 Supervisor 软件都处于同一个信任域。

但必须注意：

- SPMP 和 Supervisor Domains 的规范状态、版本与目标 CPU 支持情况必须单独核实。
- 不能因为某个工作组草案中描述了机制，就认为目标 N300 或其他 RISC-V CPU 已经实现。
- 对于基础 Secure Boot，PMP/Smepmp、SoC I/O 保护和可信启动链仍是首先需要明确的部分。
- 若采用 TEE 或多 Supervisor Domain，需进一步分析域切换、共享内存、设备归属、中断、调试和度量机制。

## 4. PMP 与 IOPMP：CPU 和 DMA 的访问保护

### 4.1 为什么 PMP 不能保护整个 SoC？

PMP 是 Hart 内部的物理内存访问保护机制。CPU 发起的指令取指和数据访问会按架构规则进行 PMP 检查。

但 SoC 中还存在其他总线 Master，例如：

- DMA 控制器；
- Ethernet / USB / SDIO 控制器；
- 显示或图像处理引擎；
- NPU；
- 其他 CPU/Hart 或安全协处理器。

这些设备可以直接向互连发起物理地址访问，不需要 CPU 代为执行 Load/Store 指令。因此它们不会自动经过某个 CPU Hart 的 PMP 检查。

如果可信镜像放在 SRAM 中，而 DMA 仍然可以写该 SRAM，那么 CPU 的 PMP 配置并不能单独保证镜像不被 DMA 篡改。

### 4.2 PMP 与 IOPMP 的职责

| 机制 | 保护对象 | 访问发起者 | 检查位置 |
| :---- | :---- | :---- | :---- |
| PMP | Hart 可访问的物理地址区域 | 对应 RISC-V Hart | CPU 物理访存路径 |
| Smepmp | 扩展 PMP 对 M-Mode 的保护 | 对应 Hart | CPU 物理访存路径 |
| IOPMP | 设备发起的物理内存访问 | DMA / I/O Bus Master | SoC I/O 访问路径 |
| IOMMU | I/O 地址转换与设备隔离 | 支持地址转换的 I/O 设备 | I/O 地址转换路径 |
| 总线防火墙 | 指定 Master 到指定资源的访问 | SoC 各类 Master | 互连或从设备入口 |

IOPMP 与 IOMMU 不等价：

- IOMMU 主要解决 I/O 地址转换和设备地址空间隔离。
- IOPMP 主要对设备发起的物理内存访问进行权限检查。
- 在存在 IOMMU 的系统中，仍需防止设备通过物理地址或其他路径绕过预期的访问控制。

### 4.3 典型 SoC 访问路径

```mermaid
flowchart TD
    CPU["RISC-V Hart"] --> PMP["PMP / Smepmp"]
    DMA["DMA Master"] --> IOPMP["IOPMP"]
    NPU["NPU Master"] --> IOPMP
    USB["USB / Ethernet Master"] --> IOPMP
    PMP --> BUS["SoC Interconnect"]
    IOPMP --> BUS
    BUS --> SRAM["Trusted SRAM"]
    BUS --> FLASH["External Flash Controller"]
    BUS --> PERIPH["Peripheral Registers"]
```

**节点解释：**

- `RISC-V Hart`：CPU 访问由该 Hart 的 PMP/Smepmp 规则约束。
- `DMA/NPU/USB`：设备作为独立 Master 发起访问，不经过 CPU PMP。
- `IOPMP`：在 I/O 访问路径检查设备访问权限。
- `SoC Interconnect`：连接多个 Master 与 SRAM、Flash 控制器、外设等资源。
- `Trusted SRAM`：保存待验证镜像、可信代码和敏感数据的目标区域。

**边解释：**

- CPU 到 PMP：CPU 访问进入 Hart 的 PMP 检查路径。
- DMA/NPU/USB 到 IOPMP：设备访问进入 I/O 保护路径。
- PMP/IOPMP 到 Interconnect：通过检查的访问才允许继续进入 SoC 互连；违规访问应按实现策略拒绝并记录/上报。
- Interconnect 到存储和外设：最终访问目标仍需确认不存在绕过保护单元的旁路路径。

图中是概念数据路径，不代表所有 SoC 必须采用完全相同的 IOPMP 物理位置。实际实现可能有多个 IOPMP 实例、不同的 Master 分组或位于不同互连入口。

### 4.4 IOPMP 设计时必须确认什么？

IOPMP 是 SoC 级保护设施，不能仅在软件架构图上画一个方框就认为安全已经成立。至少要确认：

1. **Master 身份如何识别**：互连是否能可靠区分 DMA、NPU、USB 等请求来源？Master ID 是否可能被非可信软件伪造？
2. **覆盖哪些访问路径**：所有能访问可信 RAM 的 DMA Master 是否都经过保护检查？是否存在调试、测试或旁路路径？
3. **保护粒度**：按地址区间、设备身份、读写/执行权限如何配置？
4. **配置权限**：谁可以修改 IOPMP 规则？安全启动早期是否由可信 M-Mode 或安全核配置并锁定？
5. **违规行为**：违规访问是拒绝、总线错误、记录错误，还是触发中断/安全复位？
6. **配置生命周期**：启动阶段、运行阶段和复位阶段的规则如何切换？
7. **多核一致性**：所有互连路径是否使用同一套安全策略？配置更新是否存在短暂的开放窗口？

#### 4.4.1 从 DMA 发起到 SRAM 的检查路径

下面以 DMA 写入可信 SRAM 为例，说明 SoC 设计评审真正需要追踪的对象。图中 `Requestor Identity` 是互连/IOPMP 集成必须提供并保护的请求源身份信息；具体字段名称、编码和传递方式应以采用的 IOPMP 版本及 SoC interconnect 规范为准。

```mermaid
flowchart LR
    D["DMA Engine"] --> Q["Interconnect Request + Trusted Requestor Identity"]
    Q --> P["IOPMP Rule Check"]
    P -->|允许| X["Interconnect / SRAM Port"]
    P -->|拒绝| E["Access Fault / Error Response"]
    E --> R["Fault Status / Interrupt / Security Log"]
    X --> S["Trusted SRAM"]
    SW["Untrusted Software"] -. "不得伪造/改写请求源身份" .-> Q
    CFG["Trusted Boot / HSM"] -->|配置并锁定规则| P
```

**必须验证的不是“DMA 有没有接到 IOPMP”，而是以下完整链路：**

1. DMA 请求到达互连时，身份由硬件端口/受信任互连逻辑确定，而不是由普通软件随请求任意填写。
2. 请求源身份在经过桥接、宽度转换、交叉开关和多级互连时不会丢失、被错误复用或被低信任 Master 伪造。
3. IOPMP 对实际物理地址、访问类型和请求源身份应用规则；具体匹配字段和规则优先级以所采用规范版本为准。
4. 拒绝结果必须阻止请求到达目标 SRAM；不能只产生告警而仍完成写入。
5. 故障状态/中断不能被非可信软件清除或屏蔽到无法审计；错误处理不能让系统转入更宽松的访问模式。
6. 通过检查的请求也不能再经另一条旁路路径到达 SRAM。

**配置建议（设计建议，非规范强制）：** 将 IOPMP 配置接口放在 Boot ROM/HSM 可控制的安全域内；普通 OS 不应能扩大自身 DMA 权限。若运行期需要重新分配设备缓冲区，应采用受控的策略更新流程，先撤销旧权限、等待在途事务完成，再安装新规则并交接缓冲区所有权。

### 4.5 IOPMP 规范状态说明

[RISC-V IOPMP 工作组仓库](https://github.com/riscv-non-isa/riscv-iopmp)在 2026-11-26 发布了 v0.86。工作组发布公告将该版本描述为澄清和文字修订；此前 v0.85 发布公告提到该版本跟进 ARC（Architecture Review Committee）评审反馈。工作组技术路线资料仍描述后续 ratification 流程需要继续推进。

因此，本文将 v0.86 标记为**工作组发布版本**，不把它表述为已经 ratified 的 RISC-V 标准。项目集成时必须记录采用的规范版本、实现模型、配置保护方式及其与 IOMMU/互连的关系，并确认目标芯片是否真正集成该单元。

## 5. 单核 BootROM 与独立安全核启动架构

### 5.1 方案 A：单核 BootROM + Bootloader

这是资源受限 MCU 常见的 Baseline 设计思路。

```mermaid
flowchart TD
    A["Reset"] --> B["Mask Boot ROM（M-Mode）"]
    B --> C["读取 OTP Root Key / 状态"]
    C --> D["加载 Stage 1 到可信 SRAM"]
    D --> E["验证签名 / Hash / 版本"]
    E --> F{"验证成功？"}
    F -->|否| G["Recovery / 安全停机"]
    F -->|是| H["Stage 1 Bootloader"]
    H --> I["验证 OS / RTOS / Firmware"]
    I --> J["配置 PMP、IOPMP 和 Debug 生命周期"]
    J --> K["启动应用或 OS"]
```

**安全特点：**

- 初始信任根由 Mask ROM 和受保护根密钥构成。
- Boot ROM 负责验证可更新的 Stage 1。
- Stage 1 负责后续镜像加载和验证。
- PMP 限制 CPU 低特权软件的访问。
- IOPMP/总线防火墙限制 DMA 等设备访问可信内存。
- Debug 在生产生命周期中必须受策略控制。

**优点：**

- 不需要额外安全处理器，芯片面积和功耗较低。
- 启动链相对简单，适合 MCU。
- BootROM、Bootloader 和安全服务可以由同一软件团队维护。

**限制：**

- 主 CPU 必须承担启动认证和安全策略执行。
- 若需要运行期密钥服务，必须保留可信 Monitor 或增加安全硬件。
- 如果普通软件仍运行在 M-Mode，单纯依赖常规 PMP 配置不足以构成强隔离。
- 需要严格控制 DMA、Debug 和其他总线 Master。

### 5.2 方案 B：独立安全核 / HSM + Host CPU

对于需要在 Host CPU 释放复位之前完成镜像认证，或要求密钥与主核物理隔离的系统，可以采用独立安全核。

```mermaid
sequenceDiagram
    participant POR as SoC Reset
    participant HSM as Security Core / HSM
    participant KEY as OTP / Secure Key Store
    participant MEM as Host Boot Memory
    participant HOST as Host RISC-V CPU

    POR->>HSM: 释放安全核复位
    POR->>HOST: 保持 Host 复位
    HSM->>KEY: 读取 Root Key / 生命周期状态
    HSM->>MEM: 读取 Host Boot Image
    HSM->>HSM: 验证 Manifest、签名、Hash、版本
    alt 验证成功
        HSM->>HOST: 配置访问策略并释放 Host 复位
        HOST->>HOST: 执行已认证镜像
    else 验证失败
        HSM->>HOST: 保持 Host 复位
        HSM->>HSM: 记录错误 / 进入恢复策略
    end
```

**安全特点：**

- 安全核拥有独立启动代码和密钥访问权限。
- Host 在镜像认证完成之前保持复位或被硬件阻止执行。
- 安全核可以提供运行期密钥服务、计数器服务和 Debug 授权。
- Host 与安全核之间需要受控 Mailbox 或共享内存接口。

**必须注意：**

- “独立安全核”不自动意味着安全。安全核自身也必须有不可变启动入口、密钥保护、Debug 控制和固件更新策略。
- HSM 释放 Host 复位的控制路径必须由硬件保证，不能仅依赖 Host 软件遵守约定。
- HSM 与 Host 共享内存必须考虑 DMA 修改、TOCTOU、缓冲区越界和命令重放。
- 安全核可以保护根密钥，但不能自动保护所有 Host 可访问的 RAM 和外设。

### 5.3 两种方案的比较

| 维度 | 单核 BootROM | 独立安全核 / HSM |
| :---- | :---- | :---- |
| 初始信任根 | Host SoC 的 Mask ROM + OTP | 安全核 ROM + 独立受保护密钥 |
| 谁验证 Host 镜像 | Host BootROM / Bootloader | 安全核 / HSM |
| Host 释放复位 | BootROM 控制后续启动 | 安全核硬件控制 |
| 密钥隔离 | 依赖 SoC 访问控制和可信 Monitor | 可由独立安全核提供更强隔离 |
| 运行期安全服务 | 需要 Resident Monitor 或额外硬件 | 可由常驻 HSM 固件提供 |
| DMA 防护 | 需要 IOPMP/总线防火墙 | 仍然需要 IOPMP/总线防火墙 |
| 面积与功耗 | 较低 | 较高 |
| 软件复杂度 | BootROM/Bootloader 逻辑较集中 | 增加 HSM 固件、Mailbox 和跨核协议 |
| 适用情况 | 成本敏感、单核 MCU | 多方供应链、主核释放前认证、密钥物理隔离需求较高 |

### 5.4 独立安全核方案的责任边界

独立安全核/HSM 可以把根密钥操作和启动认证从 Host CPU 中分离，但它不会自动保护 Host 的全部资源。特别是，HSM 验证完成与 Host 实际执行之间，仍然需要硬件维持 Host 镜像和关键资源的完整性。

| 安全责任 | HSM / 安全核 | SoC 硬件必须配合的部分 |
| :---- | :---- | :---- |
| 根密钥使用 | 在安全核内部执行验签/派生，避免导出私钥或 HUK | OTP/密钥槽隔离、密钥总线访问控制 |
| Host 复位控制 | 决定何时允许 Host 启动 | Reset Controller 必须确保 Host 不能自行提前解除复位 |
| Host 镜像认证 | 验证 Manifest、签名、Hash、目标和版本 | 认证后镜像存储必须防止 DMA/其他 Master 篡改 |
| DMA/NPU 访问控制 | 可请求配置或管理策略 | IOPMP/防火墙必须实际位于所有相关访问路径 |
| Debug 生命周期 | 提供授权策略或生命周期状态 | DM/DTM/DMI 和测试入口必须执行门控 |
| 运行期共享内存 | 提供受控服务接口 | 共享缓冲区需有地址范围、所有权和并发访问保护 |

**关键结论：** HSM 证明“镜像被授权”，Reset Controller 保证“Host 只能在授权后运行”，IOPMP/防火墙保证“镜像在交接前后不被其他 Master 篡改”。三者职责不同，不能互相替代。

## 6. Debug 生命周期安全

### 6.1 为什么 Debug 是安全启动的一部分？

RISC-V Debug 架构支持调试器控制 Hart，包括暂停/恢复、访问寄存器、执行 Program Buffer，以及在部分实现中通过系统总线访问内存。

这意味着 Debug 路径可能拥有比普通软件更高的系统观察和控制能力。

如果量产设备仍允许未授权 Debug：

- 攻击者可能暂停 CPU 并修改执行状态；
- 读取 RAM 中的明文固件或密钥；
- 修改启动配置或安全策略；
- 绕过正常软件接口直接访问内存和外设；
- 在复位后第一条指令执行前进入调试状态。

因此，Debug 必须纳入安全启动和产品生命周期设计，而不是只作为研发工具处理。

### 6.2 RISC-V Debug Module 提供了什么？

[RISC-V Debug Specification v1.0](https://docs.riscv.org/reference/debug/index.html) 定义了 Debug Transport Module、Debug Module Interface 和 Debug Module 等调试体系结构。

Debug Module 的能力包括：

- Halt / Resume Hart；
- 读取或写入 Hart 通用寄存器；
- 通过抽象命令访问部分寄存器；
- 可选 Program Buffer；
- 可选系统总线访问；
- 可选 Halt-on-Reset。

其中复位控制特别值得注意：Debug Specification v1.0 要求 DM 提供可用于从复位后第一条指令开始调试的复位控制能力；独立的 Halt-on-Reset 功能是可选能力，由 `dmstatus.hasresethaltreq` 指示。Hart 复位释放时，若 `haltreq` 或已实现的 `resethaltreq` 处于有效状态，Hart 可能立即进入 Debug Mode。因此，不能只在 BootROM 启动之后才考虑 Debug 权限控制。

### 6.3 Debug 访问路径与复位介入点

RISC-V Debug 架构通常包含以下逻辑路径：

```mermaid
flowchart LR
    PROBE["外部调试器"] --> DTM["Debug Transport Module（DTM）"]
    DTM --> DMI["Debug Module Interface（DMI）"]
    DMI --> DM["Debug Module（DM）"]
    DM --> HART["Hart Debug Control"]
    DM --> SBA["可选 System Bus Access"]
    HART --> CORE["Hart / Debug Mode"]
    SBA --> BUS["SoC Interconnect"]
    RST["Reset Controller"] <--> DM
```

**节点与边说明：**

- 外部调试器通过实现支持的传输接口进入 DTM；JTAG 是常见方式，但不是唯一可能的系统集成方式。
- DTM 将传输层请求转换为 DMI 访问。
- DMI 是 Debug Module 的寄存器访问接口。
- DM 可以控制 Hart halt/resume、访问寄存器，并按实现支持 Program Buffer、Abstract Memory Access 或 System Bus Access。
- DM 与 Reset Controller 的关系必须按实现检查，尤其是复位后立即进入 Debug Mode 的路径。

**规范明确的能力边界：** Debug Specification v1.0 要求 DM 提供用于从复位后第一条指令开始调试的复位控制能力；是否支持独立的 Halt-on-Reset 功能由实现能力字段说明。`haltreq`/`resethaltreq` 等请求在复位释放时可能使 Hart 立即进入 Debug Mode。System Bus Access 是可选能力，但若实现，必须纳入安全访问矩阵。

### 6.4 Debug Authentication 与生命周期控制


Debug Specification 提供了 Debug Module 的认证状态接口，例如 `authenticated`、`authbusy` 和 `authdata`。规范允许实现通过认证机制控制 Debug Module 的访问；具体认证算法和密钥管理由平台实现决定。

**一个容易遗漏的规范细节：** 如果某个 Debug Module 根本没有实现认证机制，`dmstatus.authenticated` 必须预置为 1。也就是说，`authenticated=1` 并不总能证明“刚刚完成了认证”；它也可能表示该 DM 没有认证功能。因此，量产安全不能只检查这个状态位。平台必须明确选择认证 Debug、生命周期硬件门控，或永久禁用/隔离 Debug，并验证所有 DTM/DMI 入口和复位控制路径。

当 Debug Module 尚未认证时，规范要求其不得与平台其余硬件交互，也不得暴露所连接 Hart 的细节，除少数认证相关状态和接口外，其他寄存器访问应受限。

平台可以采用以下策略：

| 生命周期 | Debug 策略 |
| :---- | :---- |
| 开发阶段 | 允许开发授权的 JTAG/SWD 调试 |
| 量产阶段 | 永久关闭 Debug，或要求强认证后开放 |
| RMA 阶段 | 通过受控授权临时开放限定权限 |
| 重新进入量产状态 | 清除临时授权并恢复生产策略 |

### 6.5 Debug 安全控制架构

```mermaid
flowchart TD
    A["JTAG / DMI Debug Request"] --> B["Debug Authentication"]
    C["OTP Lifecycle / Debug Policy"] --> B
    B --> D{"认证与生命周期策略通过？"}
    D -->|否| E["Debug Module 保持锁定"]
    D -->|是| F["按策略开放 Debug 权限"]
    F --> G["限定 Hart / Memory / Register / Reset 权限"]
    G --> H["审计、超时或重新锁定"]
```

**节点与边说明：**

- JTAG/DMI 是外部调试访问入口。
- OTP Lifecycle / Debug Policy 提供当前产品生命周期和调试策略。
- Debug Authentication 验证访问者是否获得授权。
- 认证失败时，Debug Module 必须保持受限。
- 认证成功也不代表必须开放所有能力；平台可以只开放指定 Hart、指定内存范围或指定调试操作。
- 调试结束后应按产品策略重新锁定，必要时复位受影响组件并重新建立可信状态。

**注意：** RISC-V Debug Specification 定义了调试架构接口，但不会替产品决定量产时永久熔断还是采用认证调试。生命周期、认证算法、权限粒度和 RMA 流程均属于平台安全设计。

## 7. 完整 RISC-V Secure Boot SoC 设计

### 7.1 系统集成目标与安全边界

本章不重复介绍各机制的原理，而是把第 2～6 章的机制组合成 SoC 级可评审设计。设计输入应至少包括：

- Reset/Boot 模式与复位域；
- 所有 Hart 及其启动状态；
- 全部总线 Master（CPU、DMA、NPU、USB、Ethernet、Debug、测试端口等）；
- Boot ROM、SRAM、外部 Flash、OTP/eFuse、密钥槽和外设地址范围；
- PMP/Smepmp、IOPMP、IOMMU、总线防火墙的实际位置；
- 启动阶段每个配置项的写入者、锁定时机和复位默认值。

### 7.2 安全启动的责任分配

| 安全目标 | 主要机制 | 责任主体 | 必须提供的证据 |
| :---- | :---- | :---- | :---- |
| Reset 后进入可信代码 | 固定入口、不可变 Boot ROM | Reset Controller、Boot ROM | Reset 向量、启动模式和旁路路径说明 |
| 验证下一阶段镜像 | Manifest、签名、Hash、版本检查 | Boot ROM / 已验证 Bootloader | 镜像格式、算法和失败处理 |
| 保护 CPU 访问 | PMP/Smepmp | 每个 Hart 的 Machine-mode 固件 | CSR 配置、权限测试和锁定状态 |
| 保护 DMA/设备访问 | IOPMP/总线防火墙 | SoC 互连与 I/O 保护逻辑 | Master 清单、覆盖路径和拒绝测试 |
| 控制调试入口 | Debug Authentication、生命周期门控 | Debug Module、Lifecycle Controller | DTM/DMI 入口和未认证隔离测试 |
| 防止旧版本回滚 | 单调计数器、受保护状态 | OTP/NVM、安全固件 | 掉电一致性、计数器不可回退证据 |
| 运行期安全服务 | M-Mode Monitor 或 HSM | 可信固件/安全核 | 服务 ABI、调用者鉴权和共享内存策略 |

### 7.3 CPU 特权级与 SoC Master × Resource 访问矩阵

本节必须区分两种不同的访问主体：

1. **Hart 内部的特权级主体**：M-Mode、S-Mode、U-Mode 的物理访问由该 Hart 的 PMP/Smepmp 约束。
2. **SoC 总线 Master**：DMA、NPU、USB、Ethernet、Debug System Bus Access 等设备发起的事务，不会因为 CPU 配置了 PMP 就自动受到保护；必须由 IOPMP、互连防火墙、SRAM 控制器或其他硬件访问控制机制约束。

#### 7.3.1 Hart 特权级访问策略模板

| Hart / 特权级 | Boot ROM | Monitor Private RAM | Stage 1 Code | Shared Buffer | OS Data RAM | OTP / Key Store |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| M-Mode Monitor | R/X | R/W | 按启动阶段 R/X | R/W（不可信输入） | 禁止或受控访问 | 受控密钥操作 |
| S-Mode OS | 禁止 | 禁止 | 禁止 | R/W | R/W | 禁止 |
| U-Mode App | 禁止 | 禁止 | 禁止 | 仅授权缓冲区 | 由 OS 页表管理 | 禁止 |

该表是权限策略示例，不是所有系统的固定映射。实际系统若没有 S-Mode，则不能把 S/U 两行视为已实现的隔离域；若 OS 在 M-Mode 运行，Smepmp 的设计目标和可表达权限需要重新评估。

#### 7.3.2 SoC 总线 Master 访问策略模板

| 总线 Master / 请求源 | Boot ROM | Monitor Private RAM | Stage 1 / OS RAM | Shared Buffer | OTP / Key Store |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Boot CPU Hart | 按 PMP/Smepmp | 按 PMP/Smepmp | 按 PMP/Smepmp | 按 PMP/Smepmp | 受控 |
| DMA Read Master | 默认禁止 | 禁止 | 按任务授权 | 按任务授权 | 禁止 |
| DMA Write Master | 默认禁止 | 禁止 | 按任务授权 | 按任务授权 | 禁止 |
| NPU IFM/Weight Read Master（若独立存在） | 禁止 | 禁止 | 按任务授权 | 按任务授权 | 禁止 |
| NPU Result/Write Master（若独立存在） | 禁止 | 禁止 | 按任务授权 | 按任务授权 | 禁止 |
| Debug SBA Master（若实现） | 生命周期策略 | 默认禁止 | 生命周期策略 | 生命周期策略 | 不得直接读出秘密 |
| HSM / 安全核 Master（若存在） | 按启动设计 | 私有/受控 | 按服务协议 | 受控共享 | 受控访问 |

**NPU Master 划分必须以 RTL 为准：**

- 有些 NPU 通过一个 DMA Master 读写所有外部数据；有些实现会将 IFM/Weight 读取和 Result 写回拆成不同接口。
- NPU 内部 SRAM 访问可能完全位于 NPU 子系统内部，不一定表现为 SoC interconnect 上的独立 Master。
- Command Processor 访问 MMIO 配置寄存器，不等于它一定拥有任意系统内存读写能力。
- 如果 IFM/Weight Read 与 Result Write 使用不同总线端口，应分别分配并验证 Requestor Identity；不能仅凭软件中的“DMA 通道编号”推断硬件身份。

#### 7.3.3 访问矩阵必须落实到硬件证据

| 需要确认的问题 | 需要的设计证据 |
| :---- | :---- |
| 每个 DMA/NPU/Debug Master 的身份从哪里产生？ | RTL 端口、互连 Requestor ID 生成逻辑 |
| 身份能否被普通软件或其他 Master 伪造？ | ID 绑定方式、互连信任边界、寄存器写权限 |
| 请求经过哪些 interconnect/bridge？ | 总线拓扑、路径图、桥接配置 |
| IOPMP 位于哪些访问路径？ | RTL 实例位置、所有入口/出口覆盖清单 |
| 拒绝事务是否真的到不了 SRAM？ | 访问拒绝仿真、目标端无写入证据 |
| 规则由谁配置、能否被 OS 修改？ | IOPMP CSR/MMIO 权限、锁定机制、生命周期策略 |

`按任务授权` 不能只写在架构表里。必须进一步定义任务描述符如何绑定 buffer 地址和长度、谁验证描述符、任务运行期间能否改变 buffer 所有权，以及任务完成/异常时如何撤销权限。

### 7.4 配置所有权与锁定时机

每个安全控制项都应记录“谁配置、何时配置、谁能修改、何时锁定、复位后默认值是什么”。

| 控制项 | 初始配置者 | 最迟配置时机 | 锁定/保护要求 |
| :---- | :---- | :---- | :---- |
| Reset/Boot 入口 | SoC 硬件 | Reset 释放前 | 普通软件不能改写可信启动入口 |
| 其他 Hart 状态 | Reset Controller / Boot ROM | Stage 1 验证前 | 非可信 Hart 不得提前执行 |
| PMP/Smepmp | Boot ROM / 可信固件 | 相关非可信软件运行前 | 依据策略锁定；每 Hart 单独核验 |
| IOPMP | 硬件默认策略 / Boot ROM / HSM | DMA 获得可信内存访问能力前 | 防止非可信软件扩大权限 |
| Debug | Lifecycle Controller / Debug Module | Debug 入口开放前 | 未认证访问必须被阻断 |
| OTP/密钥槽 | OTP Controller / 安全子系统 | 首次使用前 | 密钥不可被普通软件读出或覆盖 |

### 7.5 启动时序与早期保护

本节把启动时序与早期保护合并。关键不是某个软件阶段名称，而是：**在每个不可信主体获得执行权或总线访问权之前，保护它可能影响的可信资源。**

```mermaid
flowchart TD
    A["SoC Reset"] --> B["硬件默认安全状态"]
    B --> C["固定入口进入 Boot ROM / 安全核"]
    C --> D["限制其他 Hart、DMA、NPU、Debug 和测试路径"]
    D --> E["建立可信 RAM / 启动缓冲区访问边界"]
    E --> F["加载镜像（受限 DMA 或 CPU copy）"]
    F --> G["验证 Manifest / Signature / Hash / Target / Version"]
    G --> H{"认证通过？"}
    H -->|否| I["拒绝执行 / 安全恢复"]
    H -->|是| J["保持镜像不可被非授权 Master 修改"]
    J --> K["跳转到已验证 Stage 1"]
    K --> L["配置运行期 PMP / Smepmp"]
    K --> M["配置运行期 IOPMP / Firewall"]
    K --> N["配置 Debug 生命周期策略"]
    L --> O["检查并锁定安全策略"]
    M --> O
    N --> O
    O --> P["释放 OS / Application / 其他 Hart"]
```

#### 阶段 A：Reset 到 Stage 1 验证完成之前

| 保护对象 | 最低要求 | 可由谁实现 |
| :---- | :---- | :---- |
| Reset 入口 | 普通软件不能改写可信启动入口；启动模式选择不能绕过认证 | Reset Controller、Boot ROM、生命周期逻辑 |
| 其他 Hart | 保持复位、停机或受硬件约束，不能提前执行非可信代码 | Reset Controller、Boot ROM |
| DMA / NPU / 其他 Master | 默认禁止访问可信启动 RAM，或只允许限定 Master/地址/长度的必要传输 | 硬件默认策略、IOPMP、总线防火墙 |
| Debug / 测试路径 | 未授权主体不能控制 Hart、访问安全 RAM 或改变启动状态 | Debug Module、生命周期控制、测试访问控制 |
| Boot ROM / Root Key | ROM 不可被普通软件改写；根密钥不可被普通 Master 读出或覆盖 | Mask ROM、OTP Controller、密钥管理硬件 |
| Stage 1 缓冲区 | 从复制开始前就建立访问边界；复制、验签和交接期间均防止非授权修改 | SRAM 控制器、IOPMP、互连防火墙 |

#### 阶段 B：Stage 1 已认证，建立运行期隔离

- 为每个 Hart 配置 PMP/Smepmp，保护 Monitor、OS、应用和共享内存。
- 配置 IOPMP/总线防火墙运行期规则，按设备功能授予最小访问权限。
- 完成 Debug 量产策略与可选 RMA 授权。
- 检查所有配置结果、规则覆盖和错误状态。
- 锁定不应在运行期改变的安全规则。
- 在安全策略建立完成前，不释放非可信 OS、应用或其他 Hart。

#### Boot ROM → Stage 1 的安全交接

Boot ROM 验证 Stage 1 成功，不等于可以把所有安全配置责任立即交给 Stage 1。交接时必须明确哪些保护已经生效、哪些配置仍由 Boot ROM 或硬件保持，以及 Stage 1 在何种条件下可以修改策略。

| 交接项目 | Boot ROM 跳转前必须完成/保持 | Stage 1 接管后的责任 |
| :---- | :---- | :---- |
| Stage 1 镜像 | 已验证实际执行镜像；保护其内容不被非授权 DMA/NPU/其他 Master 修改 | 在自身运行期策略建立前，保持镜像保护；不从未经验证的替代位置重新取指 |
| CPU PMP/Smepmp | 至少保证 Boot ROM 和 Stage 1 当前执行路径可用；若已设置 MML/MMWP，明确交接时 CSR 状态 | 核验继承状态；按设计完成剩余 PMP 配置和锁定；不得假设 PMP 状态自动跨 Hart 复制 |
| IOPMP / 总线防火墙 | 可信 RAM 的早期保护已生效；非必要 Master 仍被限制 | 安装运行期最小权限规则；规则更新期间先撤销旧权限、处理在途事务，再交接 buffer 所有权 |
| Debug / 测试入口 | 量产生命周期策略已生效，不能因跳转而重新开放未授权入口 | 维持策略；任何 RMA/授权调试流程必须单独认证并审计 |
| 其他 Hart | 保持复位/停机或受硬件限制 | 仅在各 Hart 的启动镜像和访问策略就绪后逐个释放 |
| Root Key / HUK | 不导出秘密；只交接必要的验证结果、Key ID 或受保护服务句柄 | 通过受控接口使用密钥服务，不把秘密复制到普通 RAM |
| 启动状态 | 记录镜像版本、认证结果、失败状态和已建立的保护策略 | 验证交接参数来源可信；失败时进入认证恢复路径 |

**Stage 1 配置失败时的处理：**

- 不得为了继续启动而清除 MML/MMWP 或放宽已锁定的 PMP 规则。
- 不得在保护配置失败后释放 OS、应用或其他 Hart。
- 若需要恢复，应复位到 Boot ROM，并重新执行受信任的认证流程；恢复镜像也必须经过认证和防回滚检查。
- 若 IOPMP 规则允许运行期更新，必须确认更新接口只对可信 Stage 1/HSM 开放，并对更新过程中的在途总线事务作出定义。

**本节假设：** 上述示例按 Stage 1 在 M-Mode 接管来描述。若产品让 Stage 1 以 S-Mode 运行，或者由 HSM 独立控制 Host Reset，交接责任和 PMP 规则需要按实际特权级与复位架构重新映射。

#### 启动配置实施顺序

1. 定义威胁模型：攻击者是否能改写外部 Flash、控制 DMA、接触 Debug、修改启动引脚或访问物理接口。
2. 定义信任根：区分 Boot ROM、ROTPK、HUK、OTP 和生命周期状态。
3. 定义启动链：明确每个阶段加载谁、验证谁、失败如何处理。
4. 在 Stage 1 验证前建立早期保护：控制其他 Hart、DMA、Debug 和可信 RAM 写权限。
5. 定义可信内存：划分 Boot ROM、Monitor、可信 RAM、共享缓冲区和非可信内存。
6. 定义 CPU 访问控制：确认 PMP/Smepmp 的实现、项数、粒度、配置时机和锁定策略。
7. 定义设备访问控制：枚举全部 DMA Master，确认 IOPMP/总线防火墙覆盖率。
8. 定义 Debug 生命周期：开发、量产、RMA、返厂后的调试权限。
9. 定义防回滚和更新：明确版本粒度、计数器写入时机、A/B 状态持久化和掉电恢复。
10. 定义运行期安全服务：决定是否保留 M-Mode Monitor 或独立 HSM。

**失败路径：** 验签失败、版本回滚、访问控制配置失败或 Debug 策略无法建立时，不得继续执行待验证镜像。恢复模式也必须经过相同信任链验证，不能作为跳过认证的后门。

**平台实现注意：** 早期保护不一定要求 Boot ROM 软件完成全部 PMP/IOPMP 配置。如果 SoC 在复位时已默认关闭 DMA、由硬件控制其他 Hart 复位、或由独立安全核管理 Debug，也可以满足目标。但必须有 RTL/寄存器/时序证据，证明这些硬件默认状态真实存在，并覆盖全部访问路径。

### 7.6 典型攻击案例：从攻击路径验证机制是否闭合

#### 案例 A：镜像验签后被 DMA 篡改（TOCTOU）

**初始条件：** Boot ROM 将固件加载到 SRAM，计算 Hash 并验证签名；DMA Master 同时具有对该 SRAM 的写权限。

```mermaid
sequenceDiagram
    participant ROM as Boot ROM
    participant SRAM as Trusted SRAM
    participant DMA as DMA Master
    participant CPU as CPU Hart
    ROM->>SRAM: 写入待验证镜像
    ROM->>SRAM: 读取镜像并计算 Hash
    ROM->>ROM: 签名验证通过
    DMA->>SRAM: 覆盖已验证代码区域
    ROM->>CPU: 跳转到镜像入口
    CPU->>SRAM: 取指执行已被修改的内容
```

**攻击成立的原因：** CPU 的 PMP 只约束对应 Hart 的物理访存，不会自动拦截 DMA 的总线写请求。若 DMA 可写该 SRAM，验证通过并不意味着后续执行内容仍保持不变。

**防护要求：**

1. 在镜像加载/验证期间，硬件默认禁止非必要 Master 写可信 SRAM，或由早期可信代码配置 IOPMP/总线防火墙。
2. 验证完成后，保持镜像区域只读/不可写，直到执行结束或安全地转移所有权。
3. 确认所有 DMA/NPU/其他 Master 的访问路径均经过保护点，不存在旁路。
4. 若使用缓存，确认 DMA 一致性、缓存维护和实际取指数据一致性；不能只验证 CPU cache 中的副本。
5. 对访问拒绝、总线错误和 IOPMP fault 建立可观测且安全的处理路径。

#### 案例 B：低信任共享数据诱导 M-Mode Monitor

**初始条件：** S-Mode OS 通过共享缓冲区向 M-Mode Secure Monitor 请求密钥服务。Monitor 先检查长度和指针，再稍后使用该缓冲区。

```mermaid
sequenceDiagram
    participant OS as S-Mode OS
    participant BUF as Shared Buffer
    participant MON as M-Mode Monitor
    OS->>BUF: 写入请求参数
    OS->>MON: ECALL(service, buffer_ptr)
    MON->>BUF: 检查长度/类型/权限
    OS->>BUF: 在检查后修改内容
    MON->>BUF: 再次读取并使用参数
    MON->>MON: 处理被篡改的请求
```

**攻击成立的原因：** PMP/Smepmp 可以限制 OS 对 Monitor 私有内存的访问，但共享缓冲区本来就允许 OS 写入。若 Monitor 检查后仍直接使用共享缓冲区，攻击者可能在检查与使用之间改变数据。

**防护要求：**

1. Monitor 不应把用户指针直接当作可信对象。
2. 在受控访问窗口内把请求复制到 Monitor 私有缓冲区。
3. 对复制后的长度、整数溢出、偏移、嵌套指针、枚举值和状态机进行完整校验。
4. 对输出缓冲区同样校验范围，避免 Monitor 将秘密写入任意 OS 地址。
5. 对 DMA 可写的共享区域，需同时使用 IOPMP/所有权协议，避免复制期间内容被并发修改。
6. 对密钥服务实行调用者授权和最小权限，不因 ECALL 到达 M-Mode 就默认请求合法。

#### 案例 C：Debug 入口绕过启动生命周期策略

Debug 攻击需要区分两种情况，不能把认证状态和生命周期授权混为一谈。

##### C1：未授权 Debug 请求介入复位启动

**初始条件：** 量产设备没有正确门控 Debug Transport / DMI，攻击者能够向 DM 发起请求。Debug Module 支持复位控制，且 `haltreq` 或实现了的 `resethaltreq` 可以使 Hart 在复位释放后进入 Debug Mode。

```mermaid
sequenceDiagram
    participant DBG as Debug Transport / DMI
    participant DM as Debug Module
    participant RST as Reset Controller
    participant HART as RISC-V Hart
    DBG->>DM: 未授权请求
    DM->>RST: 请求 Hart Reset（若平台允许）
    RST->>HART: 复位释放
    alt haltreq 或已实现的 resethaltreq 仍有效
        DM->>HART: Hart 进入 Debug Mode
        Note over HART: Boot ROM 正常启动流程被调试控制介入
    else 请求被认证/生命周期门控拒绝
        DM-->>DBG: 拒绝未授权访问
        HART->>HART: 从可信 Reset Vector 启动
    end
```

规范边界：

- `haltreq` 是对运行中或刚从复位出来的 Hart 的停机请求。
- `resethaltreq` 是可选的每 Hart halt-on-reset 状态，由 `dmstatus.hasresethaltreq` 表示是否实现。
- Debug Module 提供复位控制能力与“复位后立即停机”是两个不同概念；后者是可选能力。
- `ndmreset`、`hartreset`、`haltreq` 和 `resethaltreq` 的实际可用性及平台连接方式必须结合 DM 实现检查。

##### C2：Debug 已认证，但量产生命周期不允许该权限

认证只说明 Debug Module 的认证门槛已经满足，不代表当前产品生命周期允许调试器执行所有 Debug 能力。例如，量产策略可能允许受限诊断，但禁止：

- Halt/Resume 关键安全 Hart；
- 读取 Monitor 私有 RAM 或密钥相关状态；
- 使用 System Bus Access 读取安全 SRAM；
- 修改启动控制、生命周期或防回滚寄存器；
- 在验证与镜像交接窗口中改变执行状态。

因此，平台必须把“Debug 身份认证”与“生命周期授权”分开：认证成功后仍要由生命周期控制逻辑决定允许哪些能力。不能把 `dmstatus.authenticated=1` 当作量产 Debug 全权限许可。

**防护要求：**

1. 对所有 DTM/DMI 入口实施一致的生命周期门控，不能只隐藏 JTAG 引脚。
2. 未认证时禁止 Debug Module 对 Hart、系统总线和安全资源产生副作用。
3. 已认证但生命周期不允许时，按能力实施最小权限，而不是简单放行整个 DM。
4. 对 `ndmreset`、`hartreset`、`haltreq`、可选 `resethaltreq`、Program Buffer、Abstract Access 和可选 SBA 分别验证。
5. 若 DM 未实现认证，规范规定 `authenticated` 预置为 1；此时必须依靠独立生命周期硬件门控或永久禁用策略，不能将该位误判为“已通过认证”。

### 7.7 安全验证矩阵与设计评审清单

安全启动不能只以“正常镜像能启动”为通过标准。每项安全目标都必须同时验证授权路径可用、未授权路径被拒绝，并检查拒绝后系统不会进入更宽松的状态。

| 验证对象 | 正向测试 | 反向/故障测试 | 需要观察的证据 |
| :---- | :---- | :---- | :---- |
| Reset / Boot ROM | 复位后进入规定 Boot ROM 入口 | 尝试改变启动源、启动配置或复位路径以绕过 ROM | Reset Vector、启动模式锁定、RTL 状态 |
| 镜像认证 | 正确签名、正确目标和版本的镜像可启动 | 篡改签名/Hash、错误设备 ID、越界加载地址、非法入口、旧版本 | 验签结果、失败状态、PC 未进入未认证镜像 |
| 可信 RAM | Boot ROM 可按策略加载和执行镜像 | 在复制、Hash、验签和交接期间发起 DMA/NPU/其他 Master 写入 | IOPMP 拒绝响应、SRAM 内容保持、无旁路 |
| PMP / Smepmp | 允许区域的 M/S/U 访问成功 | 对每个区域执行越权读、写、取指；尝试修改锁定项 | Access Fault、CSR 读回、锁定状态 |
| MML/MMWP 切换 | 设置后 Boot ROM 后续代码、栈和异常入口仍可访问 | 构造未匹配访问、非法 M-Mode 取指和数据访问 | 预期 Access Fault，系统进入受控失败处理 |
| IOPMP | 被授权 Master 在授权地址范围访问成功 | 未授权 Master、错误 Requestor Identity、越界地址和错误访问类型 | 请求被拒绝且未到达目标、故障记录 |
| Debug | 开发/授权生命周期按策略调试；量产受限诊断仅开放批准能力 | 未认证 DMI、量产已认证但未授权的 halt/SBA、复位期间 halt、替代 DTM/测试入口 | DM 状态、Hart 状态、总线访问无副作用，能力门控符合生命周期策略 |
| 防回滚 | 当前授权版本启动 | 降低版本号、篡改计数器状态、更新中断电 | 单调状态不回退、旧镜像拒绝执行 |
| 更新/恢复 | 合法 A/B 更新和恢复成功 | 下载中断电、试启动失败、恢复镜像篡改 | 状态机一致性、恢复链仍执行认证 |

#### 必须覆盖的故障注入点

- Boot ROM 读取根密钥或生命周期状态时复位。
- 镜像复制中途复位或 DMA 并发写入。
- Hash 计算期间修改可信 RAM。
- 签名验证通过后、跳转前发起总线写入。
- PMP/Smepmp 配置到一半发生异常或复位。
- 设置 MML/MMWP 后访问当前代码、栈、异常向量和必要 MMIO。
- IOPMP 配置或锁定过程中发生复位。
- Debug 在 POR、系统复位和 Hart 复位期间发起控制请求。
- 防回滚计数器更新期间掉电。

#### 设计评审必须回答的问题

- [ ] 所有可访问可信 SRAM 的 Master 是否已列全，包括 DMA、NPU、USB、Ethernet、Debug SBA、测试端口和其他加速器？
- [ ] 每个 Master 的身份是否由可信硬件路径确定，跨互连后是否保持正确？
- [ ] Boot ROM 在处理不可信镜像前，是否已经保护可信工作区？
- [ ] 复制、验签和执行是否针对同一份内容，期间是否持续防止非授权写入？
- [ ] 每个 Hart 是否在执行非可信代码前完成 PMP/Smepmp 配置？
- [ ] MML/MMWP 设置后，当前 PC、栈、异常路径和必要 MMIO 是否仍满足权限规则？
- [ ] `RLB` 是否只在必要配置窗口开放，并在正常运行前按策略关闭？
- [ ] IOPMP 是否真正覆盖所有访问路径，拒绝响应是否阻止事务到达目标？
- [ ] Debug 未实现认证时，是否由生命周期硬件门控或永久禁用策略保护？
- [ ] 所有拒绝路径、异常、故障状态和恢复流程是否经过验证？

**证据要求：** 每个通过项都应关联具体 RTL 模块/信号、寄存器配置、仿真用例或实测记录。仅有架构图或软件流程说明，不足以证明硬件访问路径已被覆盖。

## 8. Arm PSG 与 RISC-V 机制映射总结

| Arm PSG 安全目标 / 机制 | RISC-V 对应机制或实现思路 | 覆盖关系 | 不能直接等同的原因 |
| :---- | :---- | :---- | :---- |
| Immutable Bootloader | Mask ROM、固定 Reset Vector | 目标可实现 | 由 SoC Reset 和 ROM 集成决定，不是 ISA 自动提供 |
| ROTPK | OTP/eFuse 中的根公钥或公钥 Hash | 目标可实现 | 用于验证签名/证书链，不等于设备唯一秘密 |
| HUK | PUF 派生秘密、OTP 派生材料或安全密钥槽 | 目标可实现 | 用于设备绑定密钥派生/封装，不能替代 ROTPK 验签 |
| SPE / NSPE | M-Mode Monitor + PMP/Smepmp，或独立安全核 | 部分覆盖，需额外系统隔离 | 特权级不是 Secure/Non-secure 世界划分 |
| SAU / MPC / PPU | PMP/Smepmp + SoC 总线防火墙 | 部分覆盖，取决于 Master/资源覆盖 | PMP 仅约束 Hart 访问 |
| SMMU / DMA 保护 | IOPMP、IOMMU、总线防火墙 | 功能有交集，需按威胁模型组合 | 地址转换、物理访问检查和互连过滤职责不同 |
| Assisted Security Subsystem | 独立 RISC-V 安全核 / HSM | 架构目标可映射，安全能力需逐项证明 | 需要独立 Reset、ROM、密钥和总线隔离 |
| Authenticated Debug | Debug Module Authentication + 生命周期控制 | 部分覆盖，依赖平台认证与门控实现 | 认证协议和量产策略由平台定义 |
| 防回滚 | OTP/NVM 单调计数器 | 目标可实现 | 计数器不可回退、抗掉电和更新策略由平台实现 |
| Measured Boot | 安全度量日志、可信存储、远程证明协议 | 目标可实现，但需定义完整度量链 | 需要定义测量对象、存储保护和证明格式 |

## 9. 结论

RISC-V SoC 可以实现 Arm PSG 所描述的可信启动安全目标，但不能简单地把 Arm TrustZone、SAU、SMMU 等名称替换成 PMP、IOPMP 和 M-Mode。

真正需要建立的是一套完整的系统信任关系：

1. Reset 后只能进入不可变可信启动入口。
2. Boot ROM 通过受保护根密钥验证下一阶段镜像。
3. 每个阶段只执行已认证的下一阶段代码。
4. PMP/Smepmp 限制 Hart 的物理内存访问。
5. IOPMP/总线防火墙限制 DMA 等设备的物理内存访问。
6. Debug Module 必须受生命周期和认证策略控制。
7. 防回滚、更新恢复和密钥撤销必须贯穿产品生命周期。
8. 若需要运行期安全服务，应明确可信 M-Mode Monitor 或独立安全核的职责。

**核心结论：RISC-V Secure Boot 不是某一条指令扩展或某一个硬件模块，而是由不可变启动根、逐级镜像认证、CPU 与 I/O 访问控制、Debug 生命周期、密钥管理和更新策略共同构成的 SoC 安全架构。**

## 10. 规范状态与参考资料

### 10.1 RISC-V 官方架构规范

| 资料 | 用途 | 状态说明 |
| :---- | :---- | :---- |
| [RISC-V Privileged Architecture — Privilege Levels](https://docs.riscv.org/reference/isa/priv/priv-intro.html) | M/S/U 特权级与执行环境 | Ratified ISA 文档 |
| [RISC-V Privileged Architecture — Machine-Level ISA / PMP](https://docs.riscv.org/reference/isa/priv/machine.html) | PMP CSR、区域匹配、权限与 Lock | Ratified ISA 文档 |
| [Smepmp Extension 1.0](https://docs.riscv.org/reference/isa/_attachments/riscv-privileged.pdf) | M-Mode PMP 增强、MML 权限表、RLB/MMWP/MML 语义 | 官方 Privileged Architecture 版本 20260120；目标 CPU 是否实现仍需核实 |
| [RISC-V Debug Specification v1.0 — Debug Module](https://docs.riscv.org/reference/debug/v1.0/debug_module.html) | DTM/DMI、DM、复位控制、认证状态、Hart halt/resume | Ratified，v1.0；无认证实现的 `authenticated` 必须预置为 1；Halt-on-Reset 为可选能力 |

### 10.2 RISC-V 工作组规范与研究资料

| 资料 | 用途 | 状态说明 |
| :---- | :---- | :---- |
| [RISC-V IOPMP Specification Repository](https://github.com/riscv-non-isa/riscv-iopmp) | 设备发起的物理内存访问控制 | 工作组规范；本文基线记录 v0.86（2026-11-26），不是基础 ISA 组成部分；ratification 状态需继续跟踪 |
| [RISC-V IOPMP Releases](https://github.com/riscv-non-isa/riscv-iopmp/releases) | IOPMP 版本历史 | v0.86 发布公告：2026-11-26；v0.85 公告提及 ARC review feedback |
| [RISC-V Platform Security Model](https://github.com/riscv/riscv-security-model) | 安全参考模型、隔离、PMP、IOPMP、Debug 等机制组合 | 工作组规范/开发中内容；其中各章节需逐项核实 ratification 状态，不可整体视为已 ratify |
| [RISC-V Security](https://riscv.org/security/) | RISC-V 安全工作方向概览 | 概览资料，不替代技术规范 |

### 10.3 Arm 参考基线

| 资料 | 用途 |
| :---- | :---- |
| Arm Platform Security Boot Guide（DEN 0072）v1.1 Release 0 | 本文安全目标、威胁模型、信任链和参考架构的来源基线 |

## 11. 待进一步研究的问题

- [ ] 目标 RISC-V CPU 实际支持哪些特权级、PMP 项数、PMP 粒度和 Smepmp 字段？
- [ ] Boot ROM 是否为 Mask ROM？Reset Vector 是否存在可被外部启动配置绕过的路径？
- [ ] ROTPK、HUK 和防回滚计数器分别存放在哪里，谁能访问？
- [ ] SoC 中有哪些 DMA / I/O Master？是否全部经过 IOPMP 或总线防火墙？
- [ ] IOPMP 采用哪个版本、哪种模型，配置是否能在启动早期锁定？
- [ ] 是否需要独立安全核在 Host 释放复位之前完成验签？
- [ ] 若采用 M-Mode Secure Monitor，是否能确保其他非可信软件不能在 M-Mode 运行？
- [ ] Debug Module 是否支持认证？是否支持 Halt-on-Reset？认证前是否完全隔离？
- [ ] A/B 更新状态、试启动次数和防回滚计数器如何保证掉电一致性？
- [ ] 是否需要 Measured Boot、远程证明和可信度量存储？
- [ ] 是否需要 SPMP、Supervisor Domains 或其他更细粒度隔离机制？目标 IP 是否实现？
- [ ] 所有安全配置是否有 RTL、寄存器、仿真和故障注入证据？
- [ ] BootROM 验证 Stage 1 之前，SoC 是否已默认限制其他 Hart、DMA、NPU、Debug 和测试端口？
- [ ] 每个 PMP/Smepmp 区域的实际 `pmpcfg`/`pmpaddr`/`mseccfg` 配置值是否经过访问正反例验证？
- [ ] IOPMP 是否覆盖所有可达可信 SRAM 的 Master，是否验证了旁路和违规响应？
- [ ] Debug 未认证时，DTM/DMI、复位控制、SBA 和其他测试入口是否全部受限？
- [ ] 若 DM 未实现认证（此时 `authenticated` 必须预置为 1），是否有独立生命周期门控或永久禁用措施？

## 12. 与其他 Wiki 的关系

- [Arm Platform Security Boot Guide（DEN 0072）原理概要](Arm_Platform_Security_Boot_Guide_Overview.md)：解释 PSG 的安全目标、威胁模型和参考架构。
- [RISC-V Secure Boot 架构与 Arm PSG 机制映射](RISC-V-Secure-Boot-Architecture-Mapping.md)：本文，解释 RISC-V 机制如何实现对应安全目标。
- [N300 Secure Boot 设计参考](N300-Secure-Boot-Design-Reference.md)：将上述机制映射到 N300/Nuclei 参考平台，分析具体产品能力和落地方案。
