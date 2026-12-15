# SoC 安全架构类型与设计策略

> - **文档类型**：技术 Wiki
> - **状态**：Draft
> - **版本**：Draft v0.3
> - **专题类型**：SoC 安全架构与选型
> - **适用范围**：RISC-V MCU / SoC，重点关注包含 Host CPU、NPU、DMA、SRAM/DDR、外部 Flash 和 RTOS/Linux 的 SoC
> - **分析对象**：Host Root of Trust、硬件密钥保护、TEE / TrustZone 类隔离、集成式 Root of Trust、独立安全芯片
> - **参考架构**：Arm TrustZone-A / TrustZone-M；OpenTitan Earl Grey / Darjeeling / Peppermint；Nuclei HSM
> - **本文目标**：解释不同安全架构为什么存在、分别防止什么攻击、增加硬件后获得什么实际收益，以及如何为 N300 + NPU SoC 选择架构
> - **证据标记**：
>   - **[官方资料]**：可由厂商或项目官方文档直接确认
>   - **[设计分析]**：基于安全边界和攻击路径的架构分析
>   - **[示例]**：用于解释攻击后果的场景，不代表某个产品已发生该事件
>   - **[待验证]**：需要具体 IP 规格、RTL、SoC 集成文档或安全评估确认

## Change History

| 版本 | 日期 | 修改内容 |
| :--- | :--- | :--- |
| Draft v0.1 | 2026-12-14 | 初稿：整理 Host CPU RoT、硬件密钥保护、独立 Security CPU/HSM、独立安全芯片等架构类型及成本收益。 |
| Draft v0.2 | 2026-12-14 | 重新组织架构分类；补充 Peppermint；增加 TrustZone-A / TrustZone-M 对比；区分执行架构、运行时隔离和产品集成形态；修正 Earl Grey / Darjeeling / Peppermint 的定位；明确 Peppermint 公开资料尚未确认的微架构细节；补充 N300 + NPU 选型建议。 |
| Draft v0.3 | 2026-12-14 | 补齐第 4.3 节（Host CPU + 不可导出密钥存储），使其与第 10.4 节方案 B 一一对应；统一 `PMP / Smepmp / SPMP` 术语并注明 Darjeeling `ePMP` 对应关系；修正第 11.4 节访问矩阵中 Host 对 RoT 私有 RAM 与密码寄存器的权限边界；补充第 11.3 节 P2/P3 分支关系说明及第 14.4 节 Wiki 互链。 |

## 1. 本文要回答的核心问题

设计 SoC 安全架构时，不应该先问“要放哪些安全模块”，而应该先问：

1. 攻击者能够控制什么？例如外部 Flash、Host OS、Debug 接口、DMA 或 NPU。
2. Host 被攻破后，攻击者能够造成什么后果？例如复制设备私钥、冒充设备、绕过升级策略或读取安全内存。
3. 即使 Host 已经失陷，芯片还需要保住哪些资产、继续执行哪些安全服务？
4. 为了保住这些资产，需要增加哪一种隔离边界？
5. 增加独立安全处理器、独立存储和总线访问控制的成本，是否值得？

本文的核心结论：

**不同安全架构的根本差异，是安全功能依赖谁执行、谁维护安全状态，以及 Host 失陷后是否还有一个可信的执行主体。**

需要区分三个不同目标：

- **启动可信**：阻止未经授权的固件获得执行权。
- **密钥不可导出**：即使 Host 被攻破，也不能直接读取长期私钥。
- **安全服务独立**：即使 Host 被攻破，仍有独立可信主体执行密钥策略、升级策略、设备身份和安全状态管理。

这三个目标不是同一件事，也不要求一定使用同一种硬件架构。

## 2. 先区分三个架构维度

前面的讨论容易把不同维度混在一起。本节先建立分类方法。

### 2.1 维度一：谁执行安全代码？

| 类型 | 执行主体 | 说明 |
| :--- | :--- | :--- |
| Host CPU RoT | 主 CPU | 主 CPU 复位后先执行不可修改的 BootROM，再验证后续固件 |
| 同核安全状态隔离 | 同一个 CPU 的 Secure / Non-secure 状态 | 通过 TrustZone 类机制隔离不同安全状态下的代码和资源 |
| 独立集成式 RoT | SoC 内独立安全子系统 | 安全子系统有自己的安全执行环境，通过受控接口服务 Host |
| 外置 RoT | 独立安全芯片 / MCU | 安全根位于另一颗芯片，通过外部接口服务主 SoC |

### 2.2 维度二：运行时如何隔离？

| 机制 | 主要职责 | 不是它的职责 |
| :--- | :--- | :--- |
| TrustZone | 划分 Secure / Non-secure 安全状态，配合内存和外设归属控制 | 不等于独立 HSM CPU |
| TEE / Enclave | 运行时保护可信代码和数据 | 不自动提供 Secure Boot |
| PMP / Smepmp / SPMP | 限制 CPU（M/S/U-Mode）对物理地址空间的访问 | 不自动限制 NPU / DMA 等其他总线 Master |
| IOPMP / Bus Firewall | 限制 DMA、NPU 等非 CPU Master 的访问 | 不负责建立软件信任链 |
| OTP / eFuse | 保存根信任信息、生命周期和受保护状态 | 不负责执行完整安全策略 |
| Crypto Engine | 执行密码运算 | 单独存在时不等于安全密钥管理 |

### 2.3 维度三：安全功能如何集成到产品？

| 集成形态 | 代表架构 | 典型场景 |
| :--- | :--- | :--- |
| 主 SoC 内由 Host CPU 建立 RoT | 自研 BootROM + OTP + Crypto | 低成本 MCU / SoC |
| 主 SoC 内的同核 Secure / Non-secure 隔离 | Arm TrustZone-A / M 类架构 | 需要运行时隔离的 MCU / Application SoC |
| 主 SoC 内集成独立 RoT | OpenTitan Peppermint / Darjeeling；Nuclei HSM 属于相近的产品角色 | 需要独立安全服务的 SoC |
| 独立安全芯片 | OpenTitan Earl Grey 作为独立安全 MCU 的使用方式 | 主 SoC 外部增加安全根 |

**重要：这三个维度可以组合，不是互斥选项。** 例如，一个 SoC 可以同时使用 Host BootROM、TEE、IOPMP 和独立 HSM。

## 3. 为什么需要不同安全架构：从攻击后果出发

假设目标芯片包含：

- RISC-V Host CPU，运行 Linux 或 RTOS；
- NPU 和 DMA；
- 外部 Flash，保存 Bootloader、Kernel 和应用；
- 网络接口，用于连接云平台；
- 每颗设备唯一的身份私钥；
- OTA 固件升级功能。

### 3.1 固件篡改：让设备执行攻击者的代码

**[示例] 攻击过程**

1. 攻击者修改外部 Flash 中的 Bootloader 或 Kernel。
2. 芯片启动时没有验证固件，或验证逻辑可以被绕过。
3. CPU 执行攻击者植入的代码。
4. 恶意代码进一步控制 OS、应用、外设和数据。

**需要的防护**

- 不可修改的 BootROM；
- OTP/eFuse 中受保护的根公钥或根公钥 Hash；
- Hash 与数字签名验证；
- 逐级验证启动链；
- 验证失败时拒绝执行；
- 防回滚策略。

**实际收益：** 攻击者可以修改外部存储介质，但不能仅凭修改镜像就让设备执行未经授权的代码。

这类需求通常不需要独立 Security CPU。Host CPU 可以在执行普通软件之前完成启动验证。

### 3.2 Host OS 被攻破：攻击者取得 Linux Root

Secure Boot 只能证明启动时加载的软件经过授权。它不能保证 Linux 在运行期间永远不会出现漏洞。

当攻击者通过漏洞取得 Linux Root 权限后，可能：

- 读取 Linux 有权限访问的文件和普通 RAM；
- 修改 OTA 程序和普通升级策略；
- 控制普通应用及其网络行为；
- 请求密码硬件执行操作；
- 配置或滥用 Host 可控制的 DMA / NPU；
- 尝试访问不应由普通软件访问的设备密钥和安全寄存器。

因此：

**启动可信不等于运行期可信。**

如果产品需要在 Host 失陷后继续保护密钥或执行安全策略，就必须增加运行时硬件隔离和可信服务机制。

### 3.3 设备身份被复制：攻击者冒充合法设备

**[示例]**

设备通过 TLS 双向认证连接云平台。每颗设备具有唯一私钥，云平台根据证书和签名识别设备身份。

如果私钥以明文保存在 Linux 可访问的文件系统或普通 RAM 中：

1. 攻击者取得 Linux Root；
2. 读取并复制私钥；
3. 将私钥复制到另一台计算机或设备；
4. 使用复制出的私钥建立认证连接；
5. 在协议允许的范围内冒充原设备。

**防护目标：** 私钥应保存在受保护的硬件密钥存储中，普通 Host 软件只能请求受控的密码操作，不能读取私钥明文。

**实际收益：** 攻击者攻破一台设备，不等于能够通过复制 Host 文件系统或普通 RAM 来复制设备身份。

但必须注意：私钥不可导出，不代表签名接口不会被滥用。攻击者仍可能控制原设备，向硬件反复请求签名。因此还需要对签名用途、调用权限、参数、速率和设备状态进行策略控制。

### 3.4 升级策略被篡改：攻击者让设备接受旧版本或恶意镜像

如果 OTA 验签、版本检查和升级决策完全由 Host Linux 软件执行，那么 Linux 被攻破后，攻击者可能修改这些软件，使其跳过检查或接受低版本固件。

如果关键策略由受保护的安全硬件或独立安全子系统执行：

- 安全子系统保存受保护的升级信任信息和安全版本状态；
- 自己验证候选固件签名或验证可信路径产生的镜像度量；
- 自己检查产品型号、镜像类型和安全版本；
- 只有策略通过后才允许提交版本状态。

**实际收益：** 修改 Linux OTA 程序本身，不足以改变安全子系统内部的升级信任策略。

前提是安全子系统自己执行检查，而不是盲目信任 Host 传来的“验签通过”或“版本号正确”标志。

### 3.5 NPU / DMA 越权访问：攻击者借总线 Master 读取安全数据

NPU 和 DMA 是独立的 SoC 总线 Master。CPU 的 PMP/Smepmp/SPMP 不能自动限制 NPU DMA。

如果 Linux 被攻破，攻击者可能利用被控制的驱动或 DMA 描述符，让 NPU/DMA 访问不应暴露的物理内存。

**需要的防护**

- IOPMP 或总线防火墙；
- Master × Memory Region 访问控制矩阵；
- 安全内存区域禁止 NPU/DMA 访问；
- 对共享缓冲区实施地址、长度、所有权和生命周期检查。

**实际收益：** 即使 Host OS 被攻破，也不能仅凭修改 DMA 描述符就访问 HSM 私有 RAM、密钥区域或其他受保护内存。

## 4. 安全架构类型一：Host CPU 自己建立 Root of Trust

### 4.1 架构

不增加独立 Security CPU。Host CPU 复位后先执行不可修改的 BootROM，使用 OTP 中的根密钥信息和密码硬件验证后续固件。

```mermaid
flowchart TD
    A["SoC Reset"] --> B["Host CPU 执行不可修改 BootROM"]
    B --> C["读取 OTP 根公钥 / Hash"]
    C --> D["调用 Hash / Signature Verification"]
    D --> E{"固件验证通过？"}
    E -->|否| F["拒绝执行 / 进入受控恢复"]
    E -->|是| G["执行已验证的下一阶段"]
    G --> H["Bootloader / OS / Application"]
```

**节点说明**

- SoC Reset：芯片进入复位启动状态。
- Host CPU：主处理器，也是启动验证代码的执行主体。
- BootROM：芯片内不可由普通软件修改的启动代码。
- OTP：保存根公钥、根公钥 Hash、生命周期或安全版本等受保护信息。
- Hash / Signature Verification：由软件、硬件加速器或二者组合完成镜像完整性和签名验证。
- Bootloader / OS / Application：逐级验证后才允许执行的软件。

**边/方向说明**

- Reset → Host CPU：复位逻辑将 CPU 引导至固定 ROM 入口。
- Host CPU → BootROM：CPU 从不可变 ROM 取指并执行。
- BootROM → OTP：读取根信任信息和启动策略。
- BootROM → 密码硬件：提交待验证数据、摘要或签名验证任务。
- 验证通过 → 下一阶段：只允许经过验证的镜像获得执行机会。
- 验证失败 → Recovery / Halt：拒绝执行不可信镜像。

### 4.2 解决的问题与收益

- 外部 Flash 中的 Bootloader 被修改；
- 未经授权的 Kernel 或固件被加载；
- 攻击者试图替换根公钥；
- 启动代码被跳转到未经验证的地址。

**收益：** 用较少的专用硬件建立启动信任链，不需要独立 Security CPU。

**不能解决：** Linux 启动后被漏洞攻破、Host 读取普通 RAM 中的秘密、Host 修改普通软件执行的升级策略、Host 控制的 DMA/NPU 越权访问。

**成本特点：** 通常是几种路线中成本较低的方案，但仍需要可靠的 BootROM、OTP、密码验证能力、启动失败处理和总线/Debug 保护。

**适用条件：** 产品主要要求启动代码可信，运行期没有必须独立于 Host 的高价值安全服务。

### 4.3 增强形态：Host CPU + 不可导出密钥存储（对应第 10.4 节方案 B）

在不引入独立 Security CPU 或 TrustZone 的前提下，可以在方案 A 基础上增加**不可导出密钥存储（Key Vault）与受控密码引擎**。长期私钥仅在硬件内部通路中使用，Host OS 只能提交运算请求并获取签名/加密结果，不能读取密钥明文。

- **解决的问题**：即使 Host Linux 被攻破，攻击者也无法直接从文件系统或普通 RAM 复制设备私钥。
- **重要边界**：防止密钥导出不等于防止密钥滥用（签名 Oracle）。若策略完全由 Host 软件控制，仍无法在 Host 失陷后独立执行复杂授权；此时需进一步评估类型二（同核隔离）或类型三（独立 iRoT）。

## 5. 安全架构类型二：同一个 CPU 内进行 Secure / Non-secure 隔离

这一类架构以 Arm TrustZone 为典型代表。它不是增加第二个 CPU，而是让同一个 CPU 能在不同安全状态下执行代码，并由硬件控制不同安全状态可访问的内存和外设。

### 5.1 TrustZone-A：面向 Cortex-A / Application SoC

**[官方资料]** TrustZone-A 将系统资源划分为 Secure World 和 Normal World。硬件根据 CPU 当前安全状态和系统互连上的安全属性，阻止 Normal World 访问 Secure World 的受保护资源。

```mermaid
flowchart TD
    A["同一个 Cortex-A CPU"] --> B["Normal World"]
    A --> C["Secure World"]
    B --> D["Normal OS：Linux"]
    C --> E["Secure Monitor / Trusted OS"]
    E --> F["Trusted Applications"]
    D <-->|"受控世界切换"| E
    G["Memory / Peripheral Security Attribution"] --- B
    G --- C
```

**节点说明**

- 同一个 Cortex-A CPU：Secure 和 Normal 两种状态由同一处理器执行。
- Normal World：运行 Linux 和普通应用。
- Secure World：运行 Trusted OS、安全服务和 Trusted Applications。
- Secure Monitor：处理安全世界与普通世界之间的受控切换。
- Memory / Peripheral Security Attribution：为内存和外设标记安全属性，并由互连和外设控制器执行访问检查。

**边/方向说明**

- CPU → Normal / Secure World：同一 CPU 在不同安全状态执行代码。
- Normal World → Secure Monitor：普通世界通过受控入口请求安全服务或切换世界。
- Secure Monitor → Secure World：在检查和保存必要状态后切换到安全世界。
- Security Attribution → Memory / Peripheral：访问请求根据安全状态和资源属性决定是否允许。

**实际解决的问题**

假设 Linux 被攻破，攻击者取得 Normal World 的最高权限：

- 攻击者仍然不能自动读取 Secure World 的私有内存；
- 不能直接访问被标记为 Secure 的外设；
- 不能直接修改 Secure World 中的可信代码和数据；
- 但仍可能通过公开的 Secure Service 接口提交恶意请求。

**收益：** 在同一个 CPU 上隔离运行时可信代码和数据，不必为所有安全服务增加独立 CPU。

**限制：** Secure World 与 Normal World 共享同一个 CPU 核心和部分系统基础设施。安全服务仍需要考虑接口滥用、共享缓存/内存侧信道、异常处理、DMA 和其他总线 Master 的访问控制。TrustZone 不自动保证 Secure World 软件没有漏洞。

### 5.2 TrustZone-M：面向 Cortex-M / MCU

TrustZone-M 同样在同一个 CPU 上引入 Secure / Non-secure 状态，但编程模型和资源归属机制不同。

主要硬件设施包括：

- Secure / Non-secure CPU State；
- SAU（Secure Attribution Unit）；
- IDAU（Implementation Defined Attribution Unit）；
- Secure Gateway / Non-secure Callable 区域；
- Secure / Non-secure 外设和中断归属控制。

```mermaid
flowchart TD
    A["Cortex-M CPU"] --> B["Secure State"]
    A --> C["Non-secure State"]
    B --> D["Secure Boot / Secure Firmware"]
    B --> E["Secure Services / Keys"]
    C --> F["RTOS / Application"]
    F -->|"受控 Non-secure Callable 入口"| G["Secure Gateway"]
    G --> E
    H["SAU + IDAU + 外设安全属性"] --- B
    H --- C
```

**节点说明**

- Secure State：执行可信启动代码和安全服务。
- Non-secure State：执行普通 RTOS 和应用。
- SAU：由 Secure 软件配置地址区域的安全属性。
- IDAU：由 SoC 实现定义的安全属性单元。
- Secure Gateway：提供从 Non-secure 状态进入指定 Secure 入口的受控路径。

**实际收益：** MCU 可以在同一个 CPU 内隔离安全固件和普通应用，保护密钥、可信启动服务和敏感外设。

### 5.3 TrustZone 与 TEE、PMP/sPMP 的关系

| 机制 | 主要作用 | 是否等价 |
| :--- | :--- | :--- |
| TrustZone-A / M | CPU 安全状态和资源安全属性隔离 | 是一种硬件安全架构 |
| TEE | 在隔离环境中运行可信 OS / 应用的整体软件环境 | 不是 TrustZone 的同义词 |
| PMP / Smepmp / SPMP | 限制 CPU 对物理内存区域的访问 | 不自动提供 Secure / Non-secure World |
| IOPMP | 限制 DMA、NPU 等非 CPU Master 的访问 | 是 SoC 访问控制补充机制 |
| HSM | 独立或受保护地提供密钥和密码服务 | 不等价于 TrustZone |

**关键结论：TrustZone 不是独立安全 CPU。** 它解决的是同一处理器内部及 SoC 资源的安全状态隔离问题；独立 HSM 解决的是安全服务是否有独立于 Host 的执行主体问题。

## 6. 安全架构类型三：集成式独立 Root of Trust（iRoT）

这一类架构在主 SoC 内集成一个安全子系统。安全子系统与 Host CPU 分开，通过 Mailbox 或其他受控接口提供安全服务。

OpenTitan 的 Darjeeling 和 Peppermint 都属于集成式 Root of Trust，但目标产品不同。

### 6.1 为什么需要集成式独立 RoT？

假设 Linux 已经被攻破：

- Host 软件不能再被认为是可信策略执行者；
- Host 可能试图读取设备私钥；
- Host 可能修改 OTA 验签和版本检查程序；
- Host 可能滥用密码硬件；
- Host 可能尝试关闭或重置安全服务。

如果密钥、策略和所有检查都由 Host 软件执行，那么 Host 失陷后，攻击者可能同时控制这些安全功能。

集成式独立 RoT 的思路是：

- 安全子系统有自己的可信启动基础；
- 安全子系统保护自己的代码、状态和密钥；
- Host 通过受控接口提出请求；
- 安全子系统独立检查请求和安全策略；
- 只有策略允许时才执行安全操作。

**收益：** Host OS 失陷不自动等于安全策略执行主体也失陷。

### 6.2 OpenTitan Darjeeling：面向服务器和复杂 SoC 的集成式安全执行环境

**[官方资料]** Darjeeling 最初是为 Rivos 服务器芯片设计的集成式安全执行环境，后来也面向其他复杂 SoC，特别是移动和 Client SoC 集成。它可作为 SoC Root of Trust、Platform Root of Trust，也可用于 Chiplet RoT 场景。

Darjeeling 的公开资料列出：

- Ibex RISC-V CPU，双核 Lockstep 配置；
- ePMP（对应已批准的 RISC-V Smepmp 扩展）；
- ROM / SRAM；
- OTP；
- AES、HMAC、KMAC、CSRNG；
- Key Manager；
- OTBN（大数运算加速器，可支持 RSA / ECC 等）；
- Mailbox；
- DMA；
- SoC Proxy；
- Boot ROM 和安全启动软件；
- 测量与证明相关能力。

**Darjeeling 的设计取舍**

它更强调功能完整性、性能和复杂 SoC 集成能力。为此提供了较完整的安全处理器、密码 IP、数据交换和 SoC 集成设施。

**[设计分析] 为什么它适合大型 SoC？**

大型 SoC 往往有多个安全域、多个处理器、复杂互连、多个固件组件和更丰富的管理需求。安全子系统需要处理的不只是“验签”，还包括：

- 平台测量和证明；
- 多个 Host / Chiplet 的安全服务；
- 密钥派生和生命周期；
- Host 与 RoT 之间的数据交换；
- 调试、告警和访问控制；
- 更高性能的密码运算。

因此，Darjeeling 的集成包装和外围设施更完整，但也带来更大的面积、功耗和集成验证工作量。

**注意：** Darjeeling 的双核 Lockstep Ibex 是 Darjeeling 的公开架构特征，不能据此推断 Peppermint 也采用相同处理器配置。

### 6.3 OpenTitan Peppermint：面向面积、成本和功耗受限 SoC 的集成式 RoT

**[官方资料]** Peppermint 是 OpenTitan 新增的 Integrated Root of Trust（iRoT）和 Secure Enclave，面向面积、成本和功耗受限的 SoC，例如：

- Wearables（可穿戴设备）；
- IoT End Nodes；
- Microcontrollers（MCU）。

它不是 Darjeeling 的简单改名，也不是用来替代 Darjeeling 的服务器版。官方明确说明两者面向不同产品需求，并会继续各自发展。

#### 6.3.1 Peppermint 要解决的实际问题

小型 MCU / IoT 产品同样需要：

- Secure Boot；
- 固件安全更新；
- 设备身份和密钥管理；
- 密码服务；
- 认证、Attestation 和 Sealing；
- 安全状态控制。

但如果完整照搬 Darjeeling，可能引入不必要的外围控制器、存储控制器、互连和常开逻辑，导致面积、成本和功耗过高。

Peppermint 的设计策略是：**保留集成式 Root of Trust 的核心安全职责，同时减少重复建设的外围设施，并尽量降低长期待机功耗。**

#### 6.3.2 Peppermint 的官方定位与设计策略

| 官方描述的能力 / 特征 | 解决的问题 | 设计收益 |
| :--- | :--- | :--- |
| Integrated Root of Trust | 主 SoC 需要片上信任根 | 不必额外放置独立安全芯片 |
| Secure Enclave | 需要受保护的安全执行和资源边界 | 安全功能与普通 Host 软件隔离 |
| Secure Boot 链的第一环 | 防止主 SoC 从未授权固件启动 | 建立主 SoC 的启动信任链 |
| DICE 链锚定 | 需要根据设备和固件状态派生身份 / 度量信任 | 支持设备身份和度量链 |
| Firmware Update 安全处理 | Host 更新程序可能被攻击 | 把关键更新安全职责交给 RoT |
| On-demand Crypto Services | Host 需要密码服务但不应直接取得密钥 | 提供按需密钥生成、认证、证明和 Sealing |
| Always-on Power Domain | 深度睡眠期间仍需控制关键安全机制 | 允许主系统大部分逻辑休眠 |
| 复用主 SoC 外设控制器和 NVM 控制器 | 小型 SoC 不希望重复集成大量控制器 | 降低面积和集成成本 |
| 低功耗待机、按需唤醒 | 安全服务不是持续高负载计算 | 降低平均功耗 |

#### 6.3.3 Peppermint 与 Darjeeling 的主要区别

| 比较维度 | Darjeeling | Peppermint |
| :--- | :--- | :--- |
| 产品定位 | 服务器和复杂 SoC | Wearables、IoT、MCU 等资源受限 SoC |
| 集成方式 | 集成式安全执行环境 | 集成式 iRoT + Secure Enclave |
| 设计优先级 | 性能、功能完整性、复杂 SoC 集成 | 面积、成本、功耗 |
| 常开策略 | 官方 Darjeeling 资料描述为 RoT 预期常开，支持 Light Sleep | 通过 Always-on 域维持关键安全控制，其余系统可进入低功耗状态 |
| 外设 / NVM 控制器 | 提供较完整的集成设施 | 尽量复用主 SoC 的外设和非易失存储控制器 |
| 密码服务 | 完整密码 IP 和安全服务 | 按需提供密钥生成、认证、Attestation、Sealing 等服务 |
| 当前成熟度 | 已有实际产品使用，但官方仍要求进一步设计验证 | 仍在开发中，功能完整和成熟时间为路线图计划 |

#### 6.3.4 Peppermint 的处理器微架构需要谨慎确认

**[待验证]** Peppermint 的公开产品介绍重点说明 iRoT、Secure Enclave、Always-on Domain、低面积低功耗、Secure Boot 和按需密码服务；这些资料不能作为其最终 CPU 核数、是否采用 Ibex、是否双核 Lockstep、PMP 配置或具体 RAM 容量的充分证据。

因此：

- 可以确认 Peppermint 是面向资源受限 SoC 的集成式 RoT；
- 可以确认其设计策略是复用主 SoC 外设 / NVM 控制器，并使用 Always-on 电源和时钟域；
- 不能仅凭 Darjeeling 的 Ibex 配置推断 Peppermint 具有相同 CPU 微架构；
- 最终应以 Peppermint RTL、datasheet、顶层配置和验证报告为准。

#### 6.3.5 Peppermint 的当前成熟度

**[官方资料，按 2026-12-14 查询]**

- lowRISC 于 2026-08-25 宣布 Peppermint 项目；
- 公开计划为 2026 年下半年开展设计；
- 软件和验证计划在 2027 年上半年完成；
- OpenTitan Roadmap 列出 Initial Implementation 为 2026 Q2–Q4、Functionally Complete 为 2027 Q2、Mature 为 2027；
- 官方明确说明路线图日期是计划，不是承诺。

**设计影响：** Peppermint 是很适合小型 SoC 研究的目标架构，但在其 RTL、软件和验证达到成熟状态之前，不应将它视为已经完成验证、可直接量产复用的 IP。

## 7. 安全架构类型四：独立安全芯片 / Discrete RoT

### 7.1 架构

安全处理器不集成在主 SoC 内，而是作为独立安全 MCU 或安全芯片，通过 SPI、I²C、专用总线或其他受控接口与主 SoC 通信。

```mermaid
flowchart TD
    A["主 SoC：Host CPU / OS / NPU"] -->|"认证 / 密码服务请求"| B["安全芯片接口"]
    B --> C["独立安全芯片"]
    C --> D["安全处理器 / ROM / OTP"]
    C --> E["密钥存储 / Crypto Engine"]
    C --> F["安全策略与设备身份"]
    C -->|"签名 / 认证结果 / 状态"| A
```

### 7.2 OpenTitan Earl Grey：独立安全 MCU

**[官方资料]** Earl Grey 是 OpenTitan 的独立低功耗安全微控制器，具备自己的 Ibex RISC-V CPU、ROM、SRAM、OTP、密码 IP、生命周期控制和 Always-on 设施。

典型使用方式：

- 作为主 SoC 外部的独立 Root of Trust；
- 作为安全 MCU；
- 为其他处理系统提供设备身份、密钥和密码服务。

**为什么需要这种形态？**

如果主 SoC 已经完成设计，或者主 SoC 不具备足够的安全硬件，增加一颗独立安全芯片可以建立与主 SoC 分离的信任根。

**实际收益：** 主 SoC 的普通软件不能仅凭自身权限直接读取安全芯片内部密钥。

**限制：** 主 SoC 仍可能滥用安全芯片提供的签名服务；外部接口仍是攻击面；安全芯片不能自动保护主 SoC 内部普通 RAM、NPU DMA 或其他总线资源。

## 8. OpenTitan 三种 Top Level 的准确定位

不能把 Earl Grey、Darjeeling 和 Peppermint 简化为“安全等级从低到高”，也不能只用“单 CPU / 双 CPU”区分。

| OpenTitan Top Level | 产品形态 | 目标场景 | 核心设计取舍 |
| :--- | :--- | :--- | :--- |
| Earl Grey | 独立安全 MCU / Discrete RoT | 作为独立安全芯片或 RoT | 独立器件，提供较完整的安全 MCU 能力 |
| Darjeeling | 集成式 Secure Execution Environment | 服务器和复杂 SoC，尤其是平台 / Chiplet RoT | 功能完整性、性能和复杂 SoC 集成 |
| Peppermint | 集成式 iRoT + Secure Enclave | Wearables、IoT、MCU 等资源受限 SoC | 小面积、低成本、低功耗、复用主 SoC 外围控制器 |

**关键结论**

- Earl Grey vs Darjeeling / Peppermint：主要是独立安全 MCU 与集成式 RoT 的产品形态差异。
- Darjeeling vs Peppermint：都是集成式 RoT，但分别针对复杂高性能 SoC 与资源受限 SoC。
- Host CPU RoT vs 独立 Security CPU：是另一个执行主体选择维度，不能与上述产品 Top Level 名称混为一谈。

## 9. Nuclei HSM 与 OpenTitan 的关系

从公开产品定位看，Nuclei HSM 与 OpenTitan Darjeeling / Peppermint 都属于在主 SoC 中提供安全子系统的路线，但具体架构和功能覆盖需要以各自规格为准。

Nuclei HSM 的公开介绍涉及：

- 独立 RISC-V 安全处理器；
- BootROM；
- eFuse；
- HASH、TRNG、CRYP / ACRYP 等密码相关模块；
- Mailbox；
- NSBS 以及运行期安全服务。

从角色上看，它与集成式独立 RoT 接近。

但不能据此推断：

- Nuclei HSM 与 Darjeeling / Peppermint 使用相同 RTL；
- 三者 CPU 配置相同；
- Key Manager、DICE、Attestation 和生命周期机制完全相同；
- 总线防火墙、DMA、Debug 和复位隔离能力完全相同。

这些需要具体 HSM IP 规格和 SoC 集成文档验证。

## 10. 三种安全目标的成本收益分析

### 10.1 目标 A：只要求启动可信

**需要保护的资产：** Bootloader、Kernel、启动固件和根信任信息。

**攻击者目标：** 修改外部 Flash 中的镜像，让芯片执行恶意代码。

**建议机制：**

- BootROM；
- OTP 根公钥或根公钥 Hash；
- Hash / 公钥验签；
- 逐级验证；
- 防回滚；
- Debug 生命周期控制。

**带来的收益：** 即使外部 Flash 被修改，未经授权的镜像也不能通过验证并获得执行权。

**不提供的保证：** Linux 启动后不被攻破；Host 普通 RAM 中的私钥安全；运行期安全服务不被 Host 控制。

**是否需要独立 Security CPU：** 通常不需要。

### 10.2 目标 B：Host 被攻破后，仍然保护私钥

**需要保护的资产：** 设备身份私钥、设备根密钥、升级密钥或其他长期秘密。

**攻击者目标：** 取得 Linux Root 后，从文件系统或普通 RAM 中复制私钥，再在其他机器上冒充设备。

**建议机制：**

- 不可导出密钥存储；
- 受控密码接口；
- 密钥用途和权限限制；
- 必要时增加安全状态绑定和调用速率限制；
- 总线防火墙，防止 DMA / NPU 访问密钥存储。

**带来的收益：** Host Root 权限不再自动等于私钥读取权限；攻击者不能仅通过复制 Host 数据就获得设备私钥。

**不提供的保证：** 签名接口不会被滥用；攻击者无法控制原设备发起请求；Host 普通业务不会被破坏。

**是否需要独立 Security CPU：** 不一定。受保护密钥存储和密码硬件可以实现私钥不可导出。如果需要复杂策略在 Host 失陷后仍独立判断，再考虑独立 Security CPU。

### 10.3 目标 C：Host 被攻破后，安全服务仍然独立运行

**需要保护的资产：** 安全策略、密钥管理状态、防回滚状态、设备身份服务和安全服务执行主体。

**攻击者目标：** 不仅窃取密钥，还要控制密钥使用规则、升级策略、设备身份认证或安全状态管理。

**建议机制：**

- 独立 Security CPU / 安全执行环境；
- 自己的 BootROM 和安全固件；
- 私有 RAM 和受保护密钥存储；
- 独立或受控的复位、电源、时钟；
- Mailbox 安全 API；
- Host / DMA / NPU 访问控制；
- 独立执行的策略检查和状态管理。

**带来的收益：** Host OS 失陷不自动导致安全策略执行主体失陷。安全子系统可以继续保护密钥、检查请求、维护防回滚状态并提供受控安全服务。

**不提供的保证：** Host 不会被拒绝服务；HSM 不存在软件漏洞；所有 Host 数据都安全；NPU/DMA 自动受到保护。

**是否需要独立 Security CPU：** 如果产品明确要求安全服务在 Host 完全失陷后仍独立执行，独立 Security CPU 是有价值的架构选择。它不是唯一可能的实现方式，但能提供更清晰的执行和策略隔离边界。

### 10.4 成本收益汇总

| 方案 | 额外硬件 | 能获得的主要收益 | 主要剩余风险 |
| :--- | :--- | :--- | :--- |
| A. Host CPU + BootROM + OTP + Crypto | ROM、OTP、密码验证能力 | 防止未授权固件启动 | Host 运行期失陷 |
| B. A + 不可导出密钥存储 | Key Vault、受控接口、访问控制 | 防止直接提取设备私钥 | 密码 API 被滥用 |
| C. B + 同核 TEE / TrustZone 类隔离 | 安全状态、内存/外设归属、TEE 软件 | Host 普通世界失陷后保护隔离域中的代码和数据 | Secure 域漏洞、接口滥用、DMA 绕过 |
| D. B + 独立集成式 RoT | 安全执行环境、私有存储、Mailbox、访问控制和电源/时钟管理 | Host 失陷后仍可独立执行安全策略和服务 | 拒绝服务、RoT 自身漏洞、其他 Master 越权 |
| E. 外置安全芯片 | 外部安全器件、接口和 PCB 成本 | 独立安全根、跨主 SoC 复用 | 外部接口滥用、主 SoC 内部资源仍需保护 |

成本不能只按 CPU 面积计算。独立安全子系统还会增加：

- ROM / RAM / OTP 和密码 IP 面积；
- 独立时钟、复位和电源管理；
- Mailbox 和共享缓冲区安全协议；
- SoC 总线防火墙及 DMA 访问控制；
- 安全固件、驱动、SDK 和工具链维护；
- 量产密钥注入、生命周期管理和返修流程；
- DV、形式验证、故障注入和安全评估工作量。

**设计原则：不是安全模块越多越好。每增加一个硬件隔离边界，都要明确它阻止了哪一种原本可成功的攻击，以及这个收益是否值得其面积、功耗、验证和维护成本。**

## 11. 面向 N300 + NPU SoC 的选型建议

假设目标 SoC 包含：

- N300 RISC-V Host CPU；
- NPU；
- DMA；
- DDR / SRAM；
- 外部 Flash；
- Linux 或 RTOS；
- 设备身份密钥和 OTA 更新功能。

### 11.1 不要先决定“照搬哪个 OpenTitan Top Level”

先根据产品安全目标选择：

| 产品要求 | 优先研究方向 | 说明 |
| :--- | :--- | :--- |
| 只要求启动可信 | Host CPU RoT + OpenTitan BootROM / Crypto / OTP 思路 | 不必因为 Secure Boot 增加独立安全核 |
| 需要 Host 运行期可信应用 | TrustZone / TEE 类隔离 | 需要确认 N300 实际支持的硬件安全状态和内存隔离能力 |
| 需要保护私钥，但不需要独立安全服务 | 不可导出密钥存储 + Crypto Engine | 不一定需要完整 HSM CPU |
| Host 失陷后仍要独立执行密钥、更新和设备身份策略 | Peppermint 类小型集成式 RoT | 与 MCU / IoT / 面积功耗受限 SoC 的目标更接近 |
| 复杂多处理器 / 高性能 SoC，需要丰富安全服务和平台 RoT | Darjeeling 类集成式安全执行环境 | 需要接受更高面积、功耗和集成复杂度 |
| 主 SoC 已定型或希望外部安全根 | Earl Grey / 外置安全芯片路线 | 独立器件，接口和供应链成本需纳入 |

### 11.2 对 N300 + NPU 的初步建议

**[设计建议]** 如果你们的目标是嵌入式 NPU SoC，且确实需要独立安全服务，Peppermint 是更合适的 OpenTitan 产品级参考方向；Darjeeling 适合用于研究完整集成式 RoT 的模块组织、访问控制、Mailbox、DMA 和安全软件机制。

这不代表现在就应该直接移植 Peppermint：

- Peppermint 目标定位更贴近 MCU / IoT / 低功耗 SoC；
- Peppermint 当前仍处于开发阶段，成熟度需要持续确认；
- Darjeeling 有更具体的公开架构和规格，可用于深入研究集成机制；
- 最终仍需根据 N300、NPU、DMA、工艺 OTP/NVM、面积和功耗预算裁剪。

### 11.3 建议的分阶段路线

| 阶段 | 设计目标 | 关键模块 |
| :--- | :--- | :--- |
| P0 | 建立启动信任根 | BootROM、OTP、Hash、签名验证、失败处理、Debug 生命周期 |
| P1 | 保护设备密钥和安全状态 | 不可导出密钥存储、密码引擎、密钥用途限制、防回滚状态 |
| P2 | 保护运行期可信程序与数据 | TEE / Enclave、PMP/Smepmp/SPMP 或 TrustZone 类机制、可信内存 |
| P3 | 在 Host 失陷后保持独立安全服务 | 独立集成式 RoT、私有 ROM/RAM、Mailbox、独立策略执行 |
| P4 | 保护所有 SoC Master 和设备生命周期 | IOPMP、Bus Firewall、NPU/DMA 隔离、Secure Debug、Attestation、恢复和量产流程 |

P0～P4 是工程规划建议，不代表所有产品必须全部实现，也不代表编号等同于标准安全等级。其中 **P2（同核 TEE）与 P3（独立集成式 RoT）在工程上常呈“二选一或按业务拆分”的分支关系**——若已决定采用独立 iRoT 承接高价值安全服务，Host 侧通常无需再建设复杂的 M-Mode 软件 TEE。

### 11.4 NPU SoC 特别需要定义的访问边界

N300 的 PMP/Smepmp/SPMP 不足以单独保护 SoC 内所有资源。NPU、DMA、USB、网络等都可能成为独立总线 Master。

建议建立 Master × Memory Region 访问控制矩阵：

| 访问主体 | 普通 DDR | Host 普通 SRAM | RoT 私有 RAM | OTP / 根密钥 | 密码寄存器 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Host CPU | 按系统策略 | 按系统策略 | 禁止（仅经 Mailbox / 独立共享区交互） | 禁止直接读根密钥 | 禁止直访 RoT 私有密码引擎（仅经受控接口/Mailbox） |
| NPU DMA | 按任务授权 | 按任务授权 | 禁止 | 禁止 | 禁止 |
| 通用 DMA | 按通道授权 | 按通道授权 | 禁止 | 禁止 | 禁止 |
| Security CPU / RoT | 按策略访问 | 受控访问 | 允许 | 受控访问 | 允许 |
| Debug / Test | 生命周期授权 | 生命周期授权 | 默认禁止 | 默认禁止 | 默认禁止 |

该表是目标设计建议，不是 N300 或某一现有芯片的已实现访问矩阵。最终权限需要结合实际总线 Master、地址映射和安全启动阶段细化。

## 12. 关键结论

1. **只要求启动可信：** Host CPU 可以执行不可变 BootROM，通过 OTP 根密钥和密码硬件建立启动信任链。通常不需要独立 Security CPU。
2. **要求 Host 被攻破后私钥仍不可导出：** 需要硬件密钥保护和受控密码接口，但不一定需要独立 Security CPU。
3. **要求 Host 被攻破后安全服务仍独立运行：** 需要不依赖 Host OS 的可信执行主体。独立集成式 RoT 可以实现这一目标，但必须配合独立启动、私有存储、访问控制和 Mailbox 策略。
4. **TrustZone 与 HSM 不等价：** TrustZone 解决同一 CPU 内 Secure / Non-secure 状态及资源隔离；HSM / 独立 RoT 解决安全服务和策略是否有独立执行主体的问题。
5. **TEE 与 Secure Boot 不等价：** Secure Boot 建立启动信任；TEE 保护运行期可信代码和数据。
6. **PMP/Smepmp/SPMP 不自动保护 NPU/DMA：** 必须在 SoC 互连或 Master 访问路径上建立 IOPMP / Bus Firewall。
7. **Earl Grey、Darjeeling、Peppermint 定位不同：** Earl Grey 是独立安全 MCU；Darjeeling 面向服务器和复杂 SoC 的集成式安全执行环境；Peppermint 面向 Wearables、IoT、MCU 等面积功耗受限 SoC 的集成式 iRoT。
8. **Peppermint 不是 Darjeeling 的替代品：** 两者服务不同产品市场和成本约束。
9. **Peppermint 的具体 CPU 微架构不能从 Darjeeling 推断：** CPU 类型、核数、Lockstep、PMP 和存储配置必须依据 Peppermint 最终 RTL / datasheet 验证。
10. **N300 + NPU 的初步方向：** 若需要独立安全服务，优先研究 Peppermint 的低面积、低功耗集成 RoT 设计策略；同时利用 Darjeeling 的公开规格研究安全子系统集成机制。不要在威胁模型和成本预算未明确前直接移植完整方案。

## 13. 尚未确认 / 待验证事项

| 项目 | 当前状态 | 后续需要的证据 |
| :--- | :--- | :--- |
| 目标 N300 配置是否具备所需 PMP / Smepmp / SPMP / TEE 能力 | [待验证] | 具体 N300 IP 版本、配置手册、CSR 和访问控制说明 |
| N300 是否支持与 TrustZone 等价的 Secure / Non-secure CPU State | [待验证] | CPU 架构手册；不能仅凭 sMPU / Smepmp / SPMP 推断 |
| 目标 SoC 是否已有 OTP/eFuse、根密钥保护和生命周期控制 | [待验证] | SoC 规格、eFuse Map、访问控制 RTL |
| Peppermint 最终 CPU 类型、核数和安全微架构 | [待验证] | Peppermint 最终 RTL、datasheet、顶层配置 |
| Peppermint 的公开 RTL / 软件 / DV 是否达到项目可复用成熟度 | [待验证] | 官方 GitHub、CI、DV 报告、成熟度状态 |
| 是否需要独立 Security CPU | [设计决策待定] | 产品威胁模型、Host 失陷后的安全服务要求、面积/功耗预算 |
| NPU/DMA 是否具备 IOPMP 或总线防火墙 | [待验证] | Interconnect、DMA、NPU Master 访问路径和 RTL |
| Nuclei HSM 的 Mailbox 命令授权、共享缓冲区保护和故障恢复 | [待验证] | HSM 商业 IP 规格和接口手册 |
| 密钥 API 是否防止签名接口滥用 | [设计待定] | 密钥用途策略、调用者鉴权、参数约束和安全状态绑定 |
| 独立 RoT 的电源、时钟、复位是否可被 Host 控制 | [待验证] | SoC 电源域、复位树、时钟树和权限设计 |
| 远程证明、设备身份和所有权转移是否属于产品需求 | [设计决策待定] | 产品安全需求、云端协议和密钥生命周期定义 |

## 14. 参考资料

### 14.1 OpenTitan / lowRISC 官方资料

1. [OpenTitan Top Levels](https://opentitan.org/toplevels/)：Earl Grey、Darjeeling、Peppermint 的官方产品定位。
2. [OpenTitan Product Architecture](https://opentitan.org/book/doc/productarchitecture.html)：OpenTitan 产品架构。
3. [OpenTitan Darjeeling Datasheet](https://opentitan.org/book/hw/top_darjeeling/doc/datasheet.html)：Darjeeling 的 CPU、存储、密码 IP、Mailbox、DMA 和软件特征。
4. [lowRISC Integrated Roots of Trust](https://lowrisc.org/integrated-root-of-trust/)：Darjeeling 与 Peppermint 的目标市场、主要设计取舍和公开技术说明。
5. [Peppermint Project Announcement](https://lowrisc.org/news/opentitan-project-kicks-off-the-peppermint-integrated-root-of-trust-for-area-constrained-socs/)：Peppermint 项目启动公告、目标设备、设计和验证计划。
6. [OpenTitan Roadmap](https://opentitan.org/roadmap/)：Peppermint 初始实现、功能完整和成熟度计划。路线图日期是计划而非承诺。
7. [OpenTitan GitHub Repository](https://github.com/lowRISC/opentitan)：RTL、软件、验证和工具。

### 14.2 Arm TrustZone 官方资料

1. [Arm TrustZone technology for Armv8-M](https://support.arm.com/documentation/100690/latest/)：TrustZone-M、SAU、IDAU 和安全状态。
2. [Arm Cortex-A Series Programmer’s Guide — TrustZone hardware architecture](https://support.arm.com/documentation/den0013/0400/Security/TrustZone-hardware-architecture)：TrustZone-A 的 Secure / Normal World 和资源隔离思想。

### 14.3 Nuclei 官方资料

1. [Nuclei HSM Subsystem 发布说明](https://crm.nucleisys.com/newsdetail.php?id=313)：HSM CPU、Mailbox、EFUSE、BROM、密码模块和 NSBS 服务。
2. [Nuclei HSM Subsystem](https://demo.nucleisys.com/hsm.php)：HSM 安全能力概览。
3. [Nuclei EcoChip T0 Secure Boot Guide](https://doc.nucleisys.com/ecochip_t0/en/html/sdk/manual/secure_boot/index.html)：Secure Boot SDK、镜像打包、eFuse 配置和启动验证流程。

### 14.4 相关 Wiki

- [《Arm Platform Security Boot Guide（DEN 0072）原理概要》](./Arm_Platform_Security_Boot_Guide_Overview.md)：Arm 平台安全启动原理。
- [《RISC-V Secure Boot 架构与 Arm PSG 机制映射》](./RISC-V-Secure-Boot-Architecture-Mapping.md)：RISC-V 安全启动机制映射。
- [《N300 Secure Boot 设计参考》](./N300-Secure-Boot-Design-Reference.md)：N300 Secure Boot 设计建议。
- 本文：《SoC 安全架构类型与设计策略》：不同安全架构的设计动机、攻击后果、成本收益与 N300 + NPU 选型。
