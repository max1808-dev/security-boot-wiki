# Arm Platform Security Boot Guide（DEN 0072）概要

> - **文档类型**：技术 Wiki  
> - **状态**：Draft  
> - **版本**：v0.4  
> - **分析对象**：Arm Platform Security Boot Guide（DEN 0072）  
> - **参考文档版本**：1.1 Release 0（July 2020）  
> - **原始文件**：`BOOT-PSG_1.1_REL.pdf`

## Change History

| 版本 | 日期 | 修改内容 |
| :---- | :---- | :---- |
| Draft v0.1 | 2026-12-11 | 初稿：总结 Arm Trusted Boot 的目标、威胁模型、信任链、软硬件设施、参考架构及实现流程 |
| Draft v0.2 | 2026-12-11 | 规范化 Markdown 表格与排版；补充 OTP 防回滚位宽限制、Authenticated Debug 生命周期、ROTPK 不可撤销性与委派机制、Measured Boot 状态清零及 RISC-V 机制映射表 |
| Draft v0.3 | 2026-12-11 | 新增第 15 节：基于 Nuclei N300 的 Secure Boot 落地参考方案，结合芯来官方 EcoChip T0 BootROM 模型与 HSM（BROM \+ NSBS \+ Mailbox）两级安全启动模型、启动流程及开源生态参考 |
| Draft v0.4 | 2026-12-11 | 展开第 15.2 节：补充 EcoChip T0 的 Boot PIN 路由、eFuse CM/SM 分组、FRTDEC 在线流解密与 Plaint Check 细节；补充 Nuclei HSM 的两级启动时序图、RFC 3394/SM4 密钥封装、Mailbox 运行时服务及三种路线选型对比 |

## 1\. 概述：这份文档要解决什么问题？

Arm Platform Security Boot Guide（以下简称 PSG）定义了一套可信启动（Trusted Boot）的安全架构和技术要求。

它要解决的核心问题是：**如何保证芯片从复位开始，直到操作系统及其他软件组件启动完成，整个启动过程运行的都是经过授权、完整性验证且符合安全策略的软件？**

安全启动并不只是验证 Bootloader 的数字签名，它需要建立一条贯穿整个软件启动过程的信任链（Chain of Trust），并保护验证过程本身。PSG 主要覆盖两个方面：

1. **安全启动（Secure Boot）**：每个启动阶段在执行新镜像之前，验证该镜像是否由可信授权方签名、内容是否完整、是否符合版本与设备策略。  
2. **度量启动（Measured Boot）**：对启动过程中加载的代码、关键数据、配置以及设备安全状态进行密码学度量，并安全保存度量结果，以便后续可信服务或远端系统验证设备启动状态。

PSG 的定位不是一套固定的硬件实现，也不是规定某种 CPU、总线、寄存器或指令的接口标准。它给出安全目标、强制要求、推荐做法和参考架构；具体硬件结构由产品威胁模型、成本和系统能力决定。

## 2\. 设计目标：需要防止哪些不安全行为？

PSG 从攻击者可能实施的行为出发，反推启动系统需要具备的保护能力。

| 攻击行为 | 攻击者的目标 | 对应防护措施 |
| :---- | :---- | :---- |
| 固件篡改 | 修改 Bootloader、可信固件或 OS | 镜像签名、Hash、逐级镜像验证 |
| 数据篡改 | 替换外部 Flash 中的固件或配置 | 可信存储、复制后完整性验证 |
| 回滚攻击 | 将固件降级到存在漏洞的旧版本 | 受保护的非易失版本计数器 |
| Debug 滥用 | 通过 JTAG/SWD 修改启动代码或读取秘密 | 安全生命周期管理、生产态锁定或认证调试 |
| 逆向工程 | 读取固件中的秘密或敏感代码 | 镜像加密、密钥保护、Secret Scrubbing |
| 持久化恶意代码 | 修改启动入口，使恶意代码在复位后继续运行 | 不可变 Bootloader、Reset Protection |
| 恶意外设 / DMA | 修改正在验证或即将执行的固件 | DMA/I/O 访问保护、可信内存隔离 |
| 更新滥用 | 安装不适用于当前设备的固件 | 签名 Manifest、设备/产品标识、更新策略 |

这里有一个重要结论：**只做数字签名验证并不足以构成完整的安全启动。** 还必须保证验证对象、验证过程和最终执行对象之间的一致性。

例如，若 CPU 在外部 Flash 上验证固件，随后攻击者又通过 DMA 修改已经加载的内容，那么"签名验证成功"并不能证明 CPU 最终执行的仍是刚才验证过的内容。这类验证与使用之间的竞争问题称为 **TOCTOU（Time-of-Check to Time-of-Use）**。因此 PSG 同时要求可信内存、并发限制、DMA 保护和执行隔离。

## 3\. 核心概念：信任从哪里来？

### 3.1 SPE 与 NSPE：划分可信和非可信软件域

PSG 使用 PSA 安全模型中的两个概念：

- **SPE（Secure Processing Environment）**：安全处理环境，包含可信 Bootloader、可信固件、SPM/Trusted OS、安全子系统和可信服务。  
- **NSPE（Non-Secure Processing Environment）**：非安全处理环境，运行一般用途的软件，例如设备驱动、通信协议栈、任务管理和应用程序。

SPE 负责建立和维护系统信任根，并保护密钥、可信状态和安全服务。NSPE 可以使用 SPE 提供的服务，但不能破坏 SPE 的完整性和机密性。

在采用 Arm TrustZone 的系统中，NSPE 对应 Normal World；但 PSG 的安全域定义并不要求所有平台都必须采用 TrustZone，也允许 SPE 与 NSPE 运行在物理隔离的不同处理器上。

### 3.2 三类关键安全资产

| 名称 | 含义 | 主要用途 |
| :---- | :---- | :---- |
| ROTPK | Root of Trust Public Key，固件验证根公钥 | 验证初始软件镜像或授权后续委派签名密钥 |
| HUK | Hardware Unique Key，硬件唯一密钥 | 作为设备绑定的根秘密，可用于派生 MAC、存储加密等密钥 |
| Trusted Memory | 可信内存 | 保存待验证的可信镜像、认证数据、密钥和安全状态 |

ROTPK 是公钥，不是用于签名的私钥；与之对应的签名私钥必须保存在离线的 HSM 或受控签名环境中。ROTPK 本身（或其 Hash）必须存放在不可被普通软件修改的位置，例如 Boot ROM、OTP/eFuse、永久锁定的片上 Flash 或安全子系统。

> **工程实践提示**：写入 OTP/Boot ROM 的 ROTPK 本身通常不可更改也不可撤销。因此量产芯片设计时，要么预留多组 ROTPK 槽位（配合撤销位掩码），要么将 ROTPK 仅用于签发可撤销的委派子密钥证书（见第 11 节）。

### 3.3 不可变 Bootloader：硬件信任根的起点

不可变 Bootloader（Immutable Bootloader）是可信启动链的第一个软件执行阶段。它必须从复位入口开始执行，通常位于：

- 片上 Mask ROM；或  
- 通过 OTP/永久锁定机制模拟 ROM 的片上 Flash 区域；或  
- 具备相应能力的片上安全处理器。

它的职责应尽量精简：

1. 从受保护位置取得 ROTPK 或 ROTPK Hash。  
2. 将下一阶段镜像及其 Manifest 加载到可信内存。  
3. 验证 Manifest 的签名和镜像完整性。  
4. 验证通过后，才将控制权交给下一阶段。

PSG 建议不要把复杂的存储管理、恢复、更新和板级初始化逻辑全部塞进不可变 Bootloader。将复杂功能放入可更新的第二阶段 Bootloader 或可信固件，既能减小 ROM 代码的攻击面，也能避免芯片量产后无法修复 ROM 缺陷。

## 4\. 安全启动如何工作：逐级建立信任链

### 4.1 总体启动流程

```
flowchart TD
    A["SoC Reset"] --> B["Immutable Bootloader"]
    B --> C["读取 ROTPK / ROTPK Hash"]
    C --> D["加载下一阶段镜像与 Manifest 至可信内存"]
    D --> E["验证签名、Hash、版本和目标设备"]
    E --> F{"验证是否通过？"}
    F -->|否| G["拒绝执行"]
    G --> H["Recovery / 记录错误 / Reset"]
    F -->|是| I["执行已验证的下一阶段"]
    I --> J["下一阶段验证它要加载的镜像"]
    J --> K{"验证是否通过？"}
    K -->|否| G
    K -->|是| L["继续启动 SPE / Trusted OS"]
    L --> M["配置隔离、保护资源"]
    M --> N["验证并启动 NSPE / OS"]
```

**图解：**

- `Immutable Bootloader` 是信任链的起点，不能由普通软件替换。  
- `ROTPK` 用于验证第一个可变软件阶段，后续阶段可以使用由根密钥授权的委派密钥。  
- 每个可信启动阶段都必须验证自己加载的软件，不能因为前一个阶段可信，就默认后续镜像也可信。  
- 任何关键验证失败，都不能执行对应镜像。

### 4.2 为什么需要多阶段 Bootloader？

PSG 允许单阶段或多阶段启动，但每个阶段都必须验证自己加载的软件。将启动代码拆成不可变阶段和可变阶段有两个主要好处：

1. **降低不可变代码的复杂度**：不可变 Bootloader 只保留必要的读取和验证能力，减少难以修复的 ROM 缺陷。  
2. **分离芯片厂商与 OEM 的职责**：芯片厂商可以先验证 OEM 的第二阶段 Bootloader，OEM 再负责板级初始化、外部 Flash 驱动、恢复机制和产品定制。

```
芯片厂商提供的不可变 Bootloader
              |
              | 验证 OEM 第二阶段 Bootloader
              v
OEM 第二阶段 Bootloader
              |
              | 验证并加载
              v
SPE 可信固件 / Trusted OS
              |
              | 配置安全隔离并验证
              v
NSPE / OS / 应用软件
```

箭头表示控制权向下一阶段转移；每次转移前都需要对待加载的软件进行授权和完整性验证。

## 5\. 镜像验证：究竟验证什么？

### 5.1 Image 与 Manifest

PSG 中的 Image 不仅可以包含可执行文件，还可以包含补丁、配置数据和启动参数。每个镜像都需要关联一个经过数字签名的 Manifest。Manifest 是镜像的安全元数据，至少需要描述：

| 字段 | 作用 |
| :---- | :---- |
| Manifest Format Version | 标识 Manifest 格式版本 |
| Signer ID | 标识签名者，通常是签名公钥的 Hash |
| Image Hash Algorithm | 指定镜像 Hash 算法 |
| Image Hash Value | 镜像预期 Hash |
| Image Size | 镜像长度 |
| Image Type | 标识镜像用途或启动阶段 |
| Product Class | 标识厂商、产品或设备类别 |
| Image Version | 用于防回滚的镜像版本 |
| Manifest Signature Algorithm | 指定签名算法 |
| Manifest Signature | 对 Manifest 字段进行数字签名 |

Manifest 的关键作用是把"谁签发、签发给什么产品、镜像是什么、版本是多少、镜像内容应当是什么"绑定在一起。

### 5.2 签名验证与 Hash 验证的分工

两者不能混为一谈：

- **数字签名验证**：确认 Manifest 来自受信任的签名者，并且 Manifest 中的元数据没有被篡改。  
- **镜像 Hash 验证**：确认实际加载到可信内存中的镜像内容与 Manifest 中声明的预期内容一致。

```
flowchart TD
    A["Manifest"] --> B["使用签名公钥验证数字签名"]
    B --> C{"Manifest 是否可信？"}
    C -->|否| X["拒绝镜像"]
    C -->|是| D["从 Manifest 取得预期 Image Hash"]
    E["外部存储中的镜像"] --> F["复制到可信内存（必要时先解密）"]
    F --> G["计算可信内存中镜像的实际 Hash"]
    D --> H["比较预期 Hash 与实际 Hash"]
    G --> H
    H --> I{"Hash 是否一致？"}
    I -->|否| X
    I -->|是| J["进入版本和策略检查"]
```

签名验证通过，不代表镜像内容一定正确；必须先将镜像固定在可信内存中，再完成 Hash 验证。

### 5.3 镜像应该在哪里验证？

PSG 特别强调可信内存：

- SPE 镜像如果位于不可信存储（如外部 SPI Flash）中，必须先复制到可信内存，复制完成之后再做完整性检查。  
- 验证所需的 Manifest 和认证数据本身也必须置于可信内存中。  
- 不应直接从不可信外部 Flash 就地执行（XIP）SPE 固件。  
- 如果镜像是加密的，应在可信内存中完成解密与完整性校验（如使用 AEAD 或校验明文/密文 Hash，具体取决于加密方案），确保解密后的明文不暴露给 NSPE 或未授权的 DMA。

## 6\. 验证过程本身必须受到保护

安全启动不仅要验证镜像，还要保护验证过程。PSG 提出了几项重要要求：

| 保护措施 | 要解决的问题 | 典型硬件/软件机制 |
| :---- | :---- | :---- |
| 可信内存 | 防止验证对象在校验前后被替换（TOCTOU） | 片上 SRAM、受保护 RAM、可信存储区 |
| 并发限制 | 防止其他处理器在验证期间干扰 | 保持其他核在 Reset/Halt，验证期间禁止不可信并发执行 |
| DMA 保护 | 防止恶意外设修改镜像或窃取秘密 | SMMU、IOPMP、PPU、总线访问控制 |
| 安全隔离 | 防止 NSPE 访问 SPE 的代码、数据和密钥 | 地址空间控制器、SAU、MPU、PPU 等 |
| Secret Scrubbing | 防止前一阶段留下的密钥泄露给后一阶段 | 移交控制权前清零或覆盖寄存器、RAM 中的秘密 |
| Debug 生命周期控制 | 防止生产设备通过调试口绕过启动保护 | 生命周期状态机、生产态关闭或通过 Authenticated Debug 授权开启 |
| Reset Protection | 防止不可信软件改变复位入口 | 锁定 Reset Vector 或相关配置寄存器 |

特别要注意：

- PSG 要求在 NSPE 开始执行之前，先正确配置 SPE 的隔离机制。如果系统有第二个处理器运行 NSPE 软件，该处理器必须保持复位或暂停，直到 SPE 完成相应固件验证。  
- 生产态的 Debug 控制并非只能"永久物理熔断"，对于需要售后分析（RMA）的场景，通常结合生命周期状态机与 **Authenticated Debug**（基于挑战-响应或签名调试证书）来实现受控解锁。

## 7\. 防回滚：为什么签名正确仍然不够？

数字签名只能证明固件是授权方签发的，不能证明它是当前允许执行的版本。攻击者可能拿一个签名完全正确、但已经存在已知漏洞的旧版本固件替换新固件。为此 PSG 要求使用受保护的非易失版本计数器（NV Rollback Counter）。

```
flowchart TD
    A["Manifest 签名验证成功"] --> B["读取 Manifest Image Version"]
    B --> C["读取受保护的 NV Rollback Counter"]
    C --> D{"Image Version 与 Counter 比较"}
    D -->|小于| E["拒绝执行：回滚攻击"]
    D -->|等于| F["允许执行"]
    D -->|大于| G["允许执行，并按更新策略提升 Counter"]
```

核心规则如下：

- **镜像版本小于计数器**：拒绝执行。  
- **镜像版本等于计数器**：允许执行。  
- **镜像版本大于计数器**：验证通过后允许执行，并在适当时机提升计数器。  
- **单调性与防溢出**：计数器不能被软件降低，也不能发生溢出。

**工程落地要点**：

1. **存储介质与位宽限制**：计数器可以放在 OTP/eFuse、只允许 SPE 访问的片上 NVM，或安全子系统中。若采用只能 0→1 单向烧录的 OTP/eFuse，通常以位计数（Hamming Weight）表示版本号，位宽直接决定了芯片生命周期内允许的安全升级次数，规划时需预留足够比特位。  
2. **独立计数器**：PSG 推荐尽可能为不同镜像设置独立计数器，避免某个组件升级影响其他组件的版本控制。  
3. **更新提交时机**：对于支持升级失败回退（A/B 双槽）的系统，不能在新镜像尚未通过启动自检时就过早提升计数器，否则新镜像启动失败后旧版本也无法再回退启动。

## 8\. Secure Boot 与 Measured Boot 的区别

两者经常一起出现，但解决的问题不同。

| 对比项 | Secure Boot | Measured Boot |
| :---- | :---- | :---- |
| 主要目的 | 阻止未经授权的软件执行 | 记录实际加载的软件、配置和设备状态 |
| 核心动作 | 验证签名、Hash、版本和策略 | 计算并扩展保存密码学度量值 |
| 失败处理 | 验证失败时拒绝执行 | 记录度量结果，供可信服务或远端验证方判断 |
| 主要用途 | 建立执行信任链 | 远程证明（Attestation）、设备状态审计 |

PSG 对 Measured Boot 的关键要求：

- **Boot State 初始化**：每次复位都必须创建全新的 Boot State（旧度量状态在复位时必须清除，防止跨复位伪造）。  
- **度量范围**：启动阶段不仅要度量后续镜像，还要度量影响软件行为的关键参数、配置文件以及**安全生命周期/调试状态**。  
- **独立度量**：即使多个组件被打包在同一个固件包中，也需要分别度量每个组件；安全子系统中加载的固件同样需要验证和度量。  
- **安全存储**：度量结果应保存在可信固件或安全子系统可保护的片上区域（如安全 RAM 或 TPM PCR），之后由可信服务提供给远端验证方。

## 9\. PSG 给出的两类参考架构

PSG 没有强制所有芯片采用同一种安全硬件，而是根据是否具备独立安全子系统，给出两类架构。

### 9.1 Baseline Architecture：基础架构

基础架构主要依靠主处理器中的 SPE 可信软件完成安全功能，硬件只提供必要的安全能力。典型组成包括：

- Immutable Bootloader；  
- Trusted RAM，或者受保护的外部内存分区；  
- OTP/eFuse；  
- 熵源（Entropy Source / TRNG）；  
- Watchdog；  
- 必要的内存和外设隔离能力。

它可以有两种存储形态：

1. **片上存储启动**：镜像位于内部可信存储，例如受保护的片上 XIP Flash。  
2. **片外存储启动**：外部存储视为不可信，镜像需要加载到可信内存中验证；防回滚计数器仍必须放在 SPE 可保护的片上存储中。

### 9.2 Assisted Architecture：辅助安全子系统架构

辅助架构在基础架构上增加独立安全子系统，用来保存 ROTPK 和高价值硬件秘密、加速或卸载密码学运算、保存防回滚计数器并提供额外的安全隔离。PSG 进一步区分两种实现：

- **被动安全子系统（Passive Security Subsystem）**：安全元件、TPM 或 Secure Element 保存 ROTPK 和硬件秘密，并向主处理器提供安全服务。若安全子系统位于片外，需要在设备装配阶段与 SoC 建立密码学配对，暴露总线上的通信也必须受到保护（防窃听与重放）。  
- **片上安全子系统（On-chip Security Subsystem）**：例如独立的 SCP、MCP 或 Secure Enclave。它可以在主 CPU 仍保持复位时，直接验证初始 SPE 镜像；验证通过后再释放主 CPU。SPE 的防回滚计数器也可以保存在该安全处理器中。

| 架构 | 验证主要由谁完成 | ROTPK / 秘密保存位置 | 主要特点 |
| :---- | :---- | :---- | :---- |
| Baseline | SPE 可信软件 | OTP、锁定 Flash 等 | 硬件要求相对少，软件承担更多工作 |
| Assisted \+ Passive | 主处理器可信软件调用安全子系统 | Secure Element / TPM | 密钥保护更强，可卸载密码运算；片外需总线保护 |
| Assisted \+ On-chip | 独立片上安全处理器 | 安全处理器内部 | 可在主 CPU 释放之前完成初始验证与隔离配置 |

## 10\. 固件更新也必须纳入安全启动体系

PSG 不只关心上电启动，还定义了安全更新的原则。

```
flowchart TD
    A["从 OTA / USB / UART 等来源获取更新"] --> B["获取签名 Manifest 和固件"]
    B --> C["验证签名、镜像 Hash 和目标设备"]
    C --> D["检查版本与更新策略"]
    D --> E{"是否允许更新？"}
    E -->|否| F["拒绝更新"]
    E -->|是| G["安装到候选镜像槽"]
    G --> H["原子化提交并重启"]
    H --> I["启动时重新验证候选镜像"]
    I --> J{"启动测试是否成功？"}
    J -->|否| K["恢复旧镜像或进入 Recovery"]
    J -->|是| L["确认新镜像并更新版本计数器"]
```

关键要求：

1. 更新包必须通过可信签名和设备策略检查。  
2. 更新服务器或下载通道不需要被当作信任根；设备只信任签名后的 Manifest。  
3. 更新操作必须是原子的。若升级过程中断，要么恢复旧状态，要么进入恢复模式。  
4. 候选镜像仍然必须经过正常启动验证，不能因为它来自更新流程就跳过验证。  
5. 更新策略可以检查目标设备、签名密钥、供电状态和更新频率等条件。

常见实现是双镜像槽（A/B Partition）：保留当前可用镜像，在另一个槽安装候选镜像，启动测试成功后再确认更新并提升防回滚计数器。

## 11\. 密钥管理与密码算法

PSG 还考虑了供应链中多个参与方的密钥管理问题。

如果整个软件栈由单一厂商控制，可以使用一个 ROTPK 和统一签名密钥；如果芯片厂商、OEM、软件供应商和设备运营方分别负责不同组件，则可以使用多个 ROTPK 或委派签名密钥（Delegated Signing Keys）。

委派签名的核心思想是：ROTPK 私钥仅用于离线签发较少变更的密钥证书，日常固件使用权限受限的子密钥签名。当子密钥泄露时，可由 ROTPK 持有者签发新证书、递增 Key Version 并移除旧密钥身份，从而在不更换硬件 ROTPK 的前提下撤销受影响的签名密钥。

PSG 给出的密码学建议包括：

- **非对称签名**：RSA 推荐 RSA-PSS；ECC 可采用 ECDSA；EdDSA 遵循 RFC 8032。  
- **Hash**：SHA-2 至少 256 bit，或 SHA-3 至少 256 bit；长期使用场景可考虑 SHA-384。  
- **KDF**：参考 NIST SP 800-108。  
- **镜像加密**：包含秘密的镜像需要加密；推荐使用带认证的加密算法（AEAD），例如 AES-GCM。  
- **密钥隔离**：同一密钥不应跨多个用途重复使用（例如签名密钥不用于加密，同一派生密钥不混用于不同域）。

对于受资源限制的 MCU，PSG 推荐参考 **IETF SUIT Manifest**；对于资源较充足的应用处理器，可以采用 **X.509v3 内容证书**。具体格式应结合解析复杂度、工具链和互操作需求决定。

## 12\. 从 PSG 落地到芯片设计，需要完成什么？

PSG 的要求最终需要转换成芯片硬件能力、启动固件、签名工具链和安全生命周期管理。

| 领域 | 需要提供的能力 | 主要责任 |
| :---- | :---- | :---- |
| 启动入口 | Reset 后固定进入不可变 Bootloader | 硬件 / Boot ROM |
| 信任根 | ROTPK 或其 Hash 不可被普通软件修改；保护 HUK | OTP/eFuse、安全存储、Security Subsystem |
| 密码学 | Hash、签名验证、必要的解密和 KDF | 硬件加速器或可信软件 |
| 可信内存 | 提供 SPE 独占或受保护的 RAM/NVM | SRAM、内存控制器、隔离单元 |
| DMA 保护 | 阻止不可信总线主设备修改可信镜像 | SMMU、IOPMP、PPU、总线访问控制 |
| 安全隔离 | SPE 与 NSPE 的代码、数据和外设访问隔离 | SAU、MPU、PMP、地址空间控制器等 |
| 防回滚 | 受保护、不可降低的 NV 版本计数器 | OTP、片上 NVM、安全子系统 |
| Debug 控制 | 生命周期状态管理与生产态锁定/认证调试 | Debug Authentication / 生命周期控制器 |
| 启动固件 | 逐级加载、验证、隔离、失败恢复 | Immutable Bootloader、SPE Firmware |
| 更新软件 | Manifest 生成、签名、验证、原子安装和恢复 | PC 端签名工具、Updater、Bootloader |
| 度量与证明 | 复位清零并安全保存启动镜像、配置与状态度量 | Boot Firmware、可信存储或安全子系统 |

### 建议的实施顺序

1. **先定义威胁模型和信任边界**：确定要保护的资产、攻击者能力、哪些存储和外设可信。  
2. **确定启动信任根**：设计不可变启动入口、ROTPK/HUK 的存储和生命周期。  
3. **确定可信内存与隔离机制**：明确 SPE 使用哪些 RAM/NVM，如何阻止 NSPE 和 DMA 访问。  
4. **定义镜像与 Manifest 格式**：确定签名算法、Hash、镜像类型、版本、目标设备和密钥标识。  
5. **设计逐级验证流程**：明确每个阶段验证谁、验证什么、验证成功后如何移交控制权。  
6. **设计防回滚与失败恢复**：定义版本计数器、OTP 位宽预算、更新提交时机、Recovery 和异常处理。  
7. **设计密钥供应链**：明确 ROTPK 所有者、固件签名者、委派关系、密钥撤销和签名操作流程。  
8. **实现 Measured Boot（如产品需要）**：定义度量对象、复位清零机制、存储位置、Boot State 格式和证明接口。  
9. **建立合规检查和验证体系**：逐条检查适用要求，记录设计证据、测试结果和不适用理由。

## 13\. 关键结论

Arm PSG 的设计可以归纳为五个相互依赖的机制：

1. **不可变信任起点**：通过 Boot ROM 或等效不可变代码，建立最初的硬件信任根。  
2. **逐级认证**：每个启动阶段验证下一阶段的镜像，形成完整的 Chain of Trust。  
3. **验证过程保护**：通过可信内存、并发限制、DMA 保护和隔离，防止验证对象或验证过程被攻击者干扰。  
4. **持续安全策略**：通过防回滚、Debug 生命周期、密钥管理和安全更新，避免启动链在产品生命周期中退化。  
5. **启动状态度量**：通过 Measured Boot 记录实际加载的软件、关键配置与生命周期状态，为后续远程证明提供依据。

**最重要的认识是：安全启动不是一个独立的验签功能，而是一套从复位入口、密钥存储、镜像验证、内存隔离、执行控制一直延伸到固件更新和生命周期管理的系统设计。** 只实现 RSA/ECC 验签，不能说明系统已经实现了 PSG 所要求的可信启动。

## 14\. 对 RISC-V SoC 设计的参考边界与机制映射

PSG 使用 PSA 的 SPE/NSPE 术语，并以 Arm TBSA 作为相关硬件能力的背景，但它讨论的核心安全机制并不依赖某一种指令集。对于 RISC-V SoC，可以迁移的是安全目标和机制，但不能直接把 Arm TrustZone、SAU、SMMU 等具体设施当作 RISC-V 平台已经具备的能力。

下表给出基于 PSG 原则向 RISC-V SoC 常见硬件机制的参考映射（属于设计映射，而非 PSG 对 RISC-V 的直接规范）：

| PSG / Arm 概念 | 安全目标 | RISC-V SoC 常见对应实现思路 |
| :---- | :---- | :---- |
| Immutable Bootloader | 复位后不可绕过的第一阶段代码 | 硬件固定 Reset Vector 指向片上 Mask ROM |
| SPE / NSPE 隔离 | 划分可信与非可信执行域 | M-Mode \+ PMP/ePMP（配合 Smepmp）隔离 S/U-Mode；或采用物理独立的 RoT 安全核 |
| SAU / MPC / PPU | 内存与外设的域访问控制 | PMP/ePMP（CPU 侧）+ 总线防火墙 / 内存保护控制器（SoC 互连侧） |
| SMMU / DMA 保护 | 防止恶意外设篡改可信内存 | RISC-V IOPMP（I/O Physical Memory Protection）或自定义总线 Master ID 过滤 |
| Assisted On-chip Security Subsystem | 独立安全核提前验证主核镜像 | 独立 RISC-V 安全协处理器（Hold 主核在 Reset 状态，验签通过后释放） |
| Debug Lifecycle / DAUTH | 生产态锁死或受控解锁调试口 | OTP 生命周期熔丝 \+ 挑战-响应 Debug Authentication 模块控制 JTAG TAP 使能 |

## 15\. 基于 Nuclei N300 的 Secure Boot 落地参考方案

针对以芯来科技（Nuclei）**N300 系列**（32 位 RV32IMACFDBPKC/Zcxlcz，对标 Arm Cortex-M4/M33）为核心的 SoC，结合芯来官方安全启动模型与开源生态，可按以下方案落地。

### 15.1 N300 可用资源与 SoC 级补齐清单

| 层次 | N300 自身可配置的资源 | SoC 级必须额外补齐的资源 |
| :---- | :---- | :---- |
| 执行与隔离 | 可配置 User Mode（U-Mode）、**PMP**（物理内存保护）、**TEE**（含 sMPU / Supervisor 模式支持） | 总线防火墙 / **IOPMP**（N300 的 PMP/sMPU 只拦截 CPU 访存，无法阻止 DMA/外设篡改可信内存） |
| 可信存储 | 可配置片上 **ILM / DLM**（支持 ECC）及 I/D-Cache | **Mask Boot ROM**（硬件固定 Reset Vector）、**OTP/eFuse**（存 ROTPK Hash、HUK、防回滚位、生命周期熔丝） |
| 密码学算力 | 可配置 RISC-V **K 扩展**（标量密码指令）或 **NICE** 自定义协处理器扩展 | 独立密码加速器（SHA/ECDSA/AES/SM2/SM3/SM4）与 **TRNG**（或直接集成芯来 HSM 子系统） |
| 调试与复位 | RISC-V Standard Debug（JTAG / cJTAG） | Debug 使能控制逻辑（关联 eFuse 生命周期熔丝或挑战-响应认证模块） |

### 15.2 芯来官方的两种安全启动参考模型

芯来官方体系中提供了两类与 Arm PSG 高度契合的安全启动参考架构：

#### 15.2.1 模型 A：单核 BootROM 模型（参考 Nuclei EcoChip T0，对应 PSG Baseline）

- **启动介质与双镜像容错**：上电后固定进入片上 **BootROM（BROM）**，通过 4 根 Boot PIN（`PAD_IOMUX_156`\~`159`）路由至串口 DFU（USART0 自动波特率）、片上 ILM、QSPI NOR Flash（`FLASH0`/`FLASH2`）或 SD/eMMC。SD/eMMC 模式下支持按 GPT 分区（`fsbl1`/`fsbl2`）或固定 LBA 偏移（`LBA128`/`LBA640`）依次校验，主镜像失败自动回退备镜像；Flash 模式亦支持勾选 **Second Image** 备份镜像。  
- **eFuse 角色分组与控制位**：区分 **CM（芯片厂商侧，eFuse Group 0）** 与 **SM（系统厂商侧，eFuse Group 3\~5）**，用于存放对称密钥/IV/DEK、非对称验签公钥，以及 **Secure Boot 使能位**、**Life Cycle（量产强制验签）**、**Lock Bootloader（锁定 Bootloader 更新）** 和 **Secure Version（防回滚版本号）**。  
- **12 种算法组合与两种加密执行路径**：支持 `ED25519`、`SM2`、`RSA2048`、`RSA4096` 搭配 `SHA256`/`SHA384`/`SM3`：  
  - **加载至 SRAM/ILM 执行**：使用 `AES-128-CBC` / `AES-256-CBC` / `SM4-CBC` 加密；BROM 解密并验签后，若启用 **`Plaint Check`**，再对明文固件做完整性校验后跳转。  
  - **FRTDEC 在线流解密 XIP 执行**：针对 Flash 就地执行（XIP）场景，配置硬件 **FRTDEC** 模块（支持 `AES-128-CTR` / `SM4-CTR`，最多 4 个独立 Region `0~3`，各配 Key、Nonce0/Nonce1 及起止地址），实现总线级透明流解密。  
- **配套工具**：提供上位机与命令行打包工具，一键完成加头、加密、签名、生成 eFuse 配置文件及 UART DFU 烧录。

#### 15.2.2 模型 B：Nuclei HSM 子系统两级模型（对应 PSG Assisted \+ On-chip）

- **硬件组成**：在 Host 旁集成紧耦合的 **HSM 安全子系统**，包含安全核（可选 **N300 / NS300 / NA300**）、独占 **`BROM`** 与 **`EFUSE`**、密码引擎（`CRYP` / `ACRYP` / `HASH` / `TRNG`），以及作为 Host 访问 HSM 唯一硬件通道的 **`MAILBOX`**。  
- **两级信任链（芯片级 → 系统级）**：

```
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

- **密钥封装与生命周期**：芯片厂商与系统厂商各自拥有独立密钥对与对称根密钥；支持 **RFC 3394（AES Key Wrap）** 与 **GB/T 36624-2018（SM4 密钥封装）**，并具备开发/量产生命周期切换、备份密钥、密钥销毁、防回滚与 Flash **on-the-fly 硬件流解密**能力。  
- **运行时安全服务与 NSTools**：`NSBS` 在启动后常驻 HSM，通过 **`MAILBOX`** 为 Host 提供密钥管理、加解密、哈希、密钥生成及受控 eFuse 烧写服务；配套 **`NSTools`** 上位机工具支持两级镜像打包、eFuse 配置、DFU 烧写，覆盖 RTL 全流程仿真到 FPGA 原型验证。

#### 15.2.3 三种 N300 落地路线选型对比

| 评估维度 | 路线 A：自研 N300 BootROM \+ MCUboot | 路线 B：Nuclei EcoChip T0 模型 | 路线 C：Nuclei HSM 两级模型 |
| :---- | :---- | :---- | :---- |
| 对应 PSG 架构 | Baseline（轻量硬件） | Baseline（增强硬件流解密） | Assisted \+ On-chip |
| 硬件成本 | 最低（N300 \+ Mask ROM \+ eFuse \+ IOPMP） | 中等（增加 FRTDEC 与密码引擎） | 较高（需额外安全核 \+ 完整 HSM 子系统） |
| 关键优势 | 开源生态成熟（MCUboot），自主可控，BOM 成本极低 | 支持 Flash XIP 在线流解密，无需大 SRAM 搬运，工具链现成 | Host 与密钥物理隔离；天然区分芯片厂与 OEM 职责；自带运行期安全服务 |
| 适用场景 | 资源/成本敏感的单核 MCU、AIoT 芯片 | 需直接从外部 Flash XIP 运行加密固件的单核芯片 | 中高安全、多方供应链、工业控制或车规 SoC |

### 15.3 基于 N300 的标准两阶段启动流程（Baseline 落地设计）

若不单独引入独立 HSM 子系统，基于 N300 单核推荐采用 **"Boot ROM \+ 可更新 Stage 1（如 MCUboot）"** 的两阶段架构：

```
flowchart TD
    A["SoC Reset（固定指向 Mask ROM）"] --> B["Stage 0: Boot ROM（M-Mode, 不可变）"]
    B --> C["锁定调试口 / 隔离 DMA 与从核"]
    C --> D["读取 eFuse: ROTPK Hash + 回滚计数器"]
    D --> E["从外部 Flash 复制 Stage 1 到片上 SRAM / ILM"]
    E --> F["验证 Stage 1 签名、Hash、版本号"]
    F -->|失败| G["进入 UART DFU 恢复模式 / 停机"]
    F -->|成功| H["执行 fence.i 刷新 I-Cache，跳转 Stage 1"]
    H --> I["Stage 1: MCUboot（M-Mode, 可更新）"]
    I --> J["检查 A/B 槽位，复制/验证应用镜像至可信 RAM"]
    J --> K["配置 PMP（L=1 锁定 SPE 资源）+ 开放非安全 DMA"]
    K --> L["清零临时密钥，mret 降权至 U-Mode 启动 RTOS / App"]
```

关键实现要点：

1. **防 TOCTOU 与 I-Cache 一致性**：外部 Flash 视为不可信，Boot ROM 必须将 Stage 1 镜像完整复制到片上可信 SRAM/ILM 后再验签；若开启了 I-Cache，跳转前必须执行 **`fence.i`** 指令（启用 `Zifencei` 扩展），防止取到旧的缓存指令。  
2. **M-Mode / U-Mode 硬件隔离**：Stage 1 在移交控制权前，配置 N300 的 **PMP 表项**（置位 Lock 位 `L=1`），将 Boot ROM、eFuse 密钥映射区及 M-Mode 监控区对 U-Mode 设为不可访问，再通过 `mret` 降权进入 U-Mode 运行 RTOS/应用。  
3. **DMA 协同保护**：由于 PMP 仅约束 N300 核心访存，必须同步配置 SoC 侧的 IOPMP 或总线防火墙，禁止非安全外设 DMA 访问 SPE 保留内存。

### 15.4 可参考的开源代码与工程实例

- **芯来官方 SDK（`Nuclei-Software/nuclei-sdk`）**：提供 N300 完整启动汇编、链接脚本、ECLIC 中断驱动，以及 **PMP / sMPU（TEE）配置与 M-Mode 降权到 U-Mode** 的官方例程，是移植 Bootloader 的底层 HAL 基础。  
- **量产参考：兆易创新 GD32VW553（基于 Nuclei N307）AN260**：完整展示了 N300 系列内核在量产 MCU 上的安全启动实践（Secure ROM \+ eFuse ROTPK Hash \+ MBL 第二阶段 Bootloader \+ ECDSA-P256 / 证书链 \+ `riscv-nuclei-elf-` 签名打包脚本）。  
- **开源安全 Bootloader**：  
  - **MCUboot（`mcu-tools/mcuboot`，Apache-2.0）**：32 位 MCU 首选开源安全 Bootloader，原生支持 RISC-V（含 RAM 加载后执行 `fence.i`），自带 `imgtool` 签名工具、TLV Manifest、A/B 槽回滚、加密镜像与串口恢复。  
  - **wolfBoot（`wolfSSL/wolfBoot`，GPLv3 / 商业授权）**：不依赖特定 RTOS 的轻量级安全 Bootloader，原生支持 RISC-V RV32、Ed25519/ECDSA 与防回滚。  
- **密码学库**：  
  - **Mbed TLS（Apache-2.0）**：MCUboot 默认后端，可通过 `MBEDTLS_*_ALT` 对接硬件密码引擎或 NICE 指令。  
  - **micro-ecc / TinyCrypt**：适用于 Mask Boot ROM 容量极度受限（如 ≤ 32 KB）的精简验签场景。

## 16\. 参考资料与章节位置

| 主题 | PSG 章节 / 页码 |
| :---- | :---- |
| 安全目标和威胁模型 | §1.1，pp.11–13 |
| SPE、NSPE、安全子系统、可信内存 | §2，pp.14–17 |
| Boot Flow 与 Chain of Trust | §3.1–3.2，pp.17–19 |
| 供应链与密钥体系 | §3.3–3.4，pp.19–22 |
| Manifest 元数据 | §3.5，pp.22–24 |
| 镜像验证、并发限制、DMA 和可信存储 | §3.6，pp.24–27 |
| Immutable Bootloader 与 Reset Protection | §3.7，pp.27–29 |
| 镜像加密与防回滚 | §3.9–3.10，pp.29–31 |
| Measured Boot 与 Attestation | §3.11，pp.31–33 |
| Baseline / Assisted 架构 | §4，pp.33–37 |
| eFlash 与安全生命周期 | §5，pp.37–38 |
| 委派签名与密钥撤销 | §6，pp.38–40 |
| 密码算法建议 | §7，pp.40–41 |
| 固件更新流程 | §8，pp.41–42 |
| 需求检查清单 | Appendix C，pp.43–46 |

## 17\. 待进一步研究的问题

本篇是总体概要，尚未针对某个具体 SoC 给出实现方案。后续设计需要进一步回答：

- [ ] Reset Vector、Boot ROM、OTP 和安全子系统之间如何建立不可绕过的信任链？  
- [ ] ROTPK、HUK、镜像签名密钥分别由谁生成、保存和使用？是否需要支持多 ROTPK 槽位或委派证书？  
- [ ] ROM 阶段需要实现哪些密码学功能，哪些应放到第二阶段？  
- [ ] 可信 RAM 如何划分，CPU、DMA 和其他总线主设备如何通过 PMP/IOPMP 或总线防火墙做访问控制？  
- [ ] 多核系统如何保证验证期间其他核保持 Reset/Halt，不被干扰？  
- [ ] 防回滚计数器采用 OTP（位宽预算是否足够？）、片上 NVM 还是安全子系统？  
- [ ] 固件更新失败时，如何保证旧镜像仍然可启动且计数器不被提前递增？  
- [ ] Debug、量产烧录、返修和 RMA 生命周期如何管理（是否引入 Authenticated Debug）？  
- [ ] 是否需要 Measured Boot、远程证明，以及对应的 Boot State 复位清零与读取接口？

这些问题应结合目标 SoC 的 RTL、启动 ROM、SDK 和安全需求逐项确认，不能仅凭 PSG 的参考架构推断具体芯片已经具备相应能力。