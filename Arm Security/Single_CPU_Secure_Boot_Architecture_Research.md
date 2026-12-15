# 单核 Secure Boot 架构调研与 N300 研究路线

> - **文档类型：** 技术调研 Wiki
> - **版本：** Draft 0.4
> - **日期：** 2026-12-15
> - **研究对象：** 单 CPU SoC 的 Secure Boot、集成式 Root of Trust（iRoT）及开源参考实现
> - **当前结论：** 以单核 RISC-V 商用产品作为启动流程参考，以 OpenTitan Earl Grey 的开源 Secure Boot 软件作为实现参考，以 Peppermint/Darjeeling 作为安全硬件与集成式 RoT 架构参考。

## Change History

| 版本      | 日期       | 变更                                                                                                                                                            |
|:----------|:-----------|:----------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Draft 0.1 | 2026-12-15 | 汇总市场产品、OpenTitan 顶层架构、开源代码可用性、单 CPU 方案边界及后续研究计划。                                                                               |
| Draft 0.2 | 2026-12-15 | 修复排版与证据标记；补充 CPU 侧与总线 Master 侧访问保护边界；说明 OpenTitan ROM 跨平台移植差异。                                                                |
| Draft 0.3 | 2026-12-15 | 恢复官方链接和 Wiki 相对链接；修正 Secure Boot 机制边界、密钥术语、ESP32-C3 芯片版本限制；补充市场方案对比、OpenTitan 移植难度分层，并调整 P1/P2 并行研究计划。 |
| Draft 0.4 | 2026-12-15 | 恢复文首多行元数据格式；合并第 9 节重复参考文献并按 1–20 顺序重排；清理代码块语言标记空格与有序列表多余缩进。 |

## 1. 研究目的与范围

### 1.1 研究目的

当前芯片只有一颗主 CPU，希望通过增加密码学加速器和必要的安全控制硬件，实现 Secure Boot。研究需要回答：

1. 市场上是否已有单 CPU Secure Boot 产品，尤其是单核 RISC-V 产品？
2. 哪些成熟产品可以作为启动流程、硬件组合、密钥管理和量产工具链的参考？
3. OpenTitan 的 Earl Grey、Darjeeling、Peppermint 分别解决什么问题？能否直接用于单 CPU 方案？
4. 哪些开源代码可以直接研究、修改或移植？哪些仍然是 ROM 固化代码或未公开实现？
5. 针对现有 N300 平台，未来需要完成哪些硬件盘点、软件移植、架构定义和安全验证？

### 1.2 本文范围

本文聚焦于：

- Secure Boot 的信任链和启动阶段；
- 单 CPU 与独立安全处理器两类架构；
- Root Key、OTP/eFuse、签名验证、密钥管理、Anti-Rollback；
- ROM、Bootloader、Manifest、Provisioning 和 Firmware Update；
- 开源参考代码、产品资料和后续移植计划。

本文不是最终安全架构规范，也不预先假设 N300 已经具备某个尚未确认的硬件能力。

### 1.3 证据标记

| 标记             | 含义                                             |
|:-----------------|:-------------------------------------------------|
| **\[官方资料\]** | 厂商或项目官方文档、产品页、源代码仓库明确说明   |
| **\[产品实现\]** | 已公开产品或 SDK 中能够确认的实现                |
| **\[分析结论\]** | 根据已确认架构和需求得出的工程判断               |
| **\[待验证\]**   | 需要进一步检查源码、芯片手册、RTL 或实测才能确认 |

## 2. 首先明确：RISC-V ISA 不等于 Secure Boot 架构

RISC-V 定义处理器指令集和相关架构扩展。Secure Boot 则还需要平台定义：

- Reset 后从哪里执行；
- Boot ROM 如何读取可信公钥；
- OTP/eFuse 如何保存信任根和生命周期状态；
- 如何访问 SHA、RSA、ECC 等密码硬件；
- 固件镜像和签名采用什么格式；
- 如何管理密钥轮换、撤销和防回滚；
- 如何控制 Debug、DMA、内存和外设访问；
- 如何进行固件更新和故障恢复。

因此，不能仅凭 CPU 是 RISC-V，就推导出它必须采用某一种 Secure Boot 方案。

RISC-V 平台规范可以提出平台级安全要求。例如服务器平台规范要求硬件 Root of Trust，并覆盖 Secure Boot、固件更新、Debug 授权等能力；但这不等于存在一套适用于所有 RISC-V MCU/SoC 的统一 Secure Boot 实现。

**结论：** 我们应当参考成熟平台的完整实现，而不是寻找一个由 RISC-V ISA 自动规定的 Secure Boot 流程。

参考：

- [RISC-V Ratified Specifications](https://docs.riscv.org/)
- [RISC-V Profiles：Profiles 与 Platform 的区别](https://github.com/riscv/riscv-profiles/blob/main/src/profiles.adoc)
- [RISC-V Server Platform Specification](https://docs.riscv.org/reference/server-platform/server_platform_intro.html)；[Server SoC Security Requirements](https://docs.riscv.org/reference/server-soc/server_soc_requirements.html)

## 3. 市场上的单 CPU Secure Boot 产品

本节优先研究已经商品化、能够从厂商资料确认安全启动能力的产品。需要区分“产品功能已经商用”和“Secure Boot 内部源码完全开放”：二者不是一回事。

### 3.1 ESP32-C3：最直接的单核 RISC-V MCU 参考

**\[官方资料\]** ESP32-C3 是单核 32-bit RISC-V MCU，最高 160 MHz。芯片提供 RSA-3072 Secure Boot、AES-XTS Flash Encryption、数字签名外设、HMAC 以及密码学硬件加速。

官方资料：

- [ESP32-C3 产品页](https://www.espressif.com/products/socs/esp32-c3)
- [ESP32-C3 Datasheet](https://www.espressif.com/sites/default/files/documentation/esp32-c3_datasheet_en.pdf)
- [Secure Boot V2 官方文档](https://docs.espressif.com/projects/esp-idf/en/latest/esp32c3/security/secure-boot-v2.html)
- [ESP-IDF GitHub](https://github.com/espressif/esp-idf)

#### 3.1.1 启动链

```mermaid
flowchart TB
    A["Reset"]
    B["不可修改的 First-stage ROM"]
    C["读取 eFuse 中的公钥 Digest"]
    D["验证 Second-stage Bootloader"]
    E{"验签通过？"}
    F["Second-stage Bootloader"]
    G["验证 Application"]
    H{"验签通过？"}
    I["执行 Application"]
    X["拒绝启动 / 尝试备用有效镜像"]

    A --> B --> C --> D --> E
    E -->|是| F
    E -->|否| X
    F --> G --> H
    H -->|是| I
    H -->|否| X
```

Secure Boot V2 的主要机制：

- ROM 验证第二阶段 Bootloader；
- 第二阶段 Bootloader 验证 Application；
- 使用 RSA-PSS-3072；
- eFuse 保存公钥摘要；
- 最多支持三个签名公钥摘要槽位；
- 支持公钥撤销；
- OTA 选择镜像时也会验证签名，验证失败可以尝试其他有效镜像。

**芯片版本限制：** ESP32-C3 的 Secure Boot V2 仅支持 v0.3（ECO3）及之后的芯片版本。因此，产品对比必须同时记录芯片 Revision，不能把 Secure Boot V2 能力无条件推广到所有 ESP32-C3 芯片。官方说明：[ESP32-C3 Secure Boot V2](https://docs.espressif.com/projects/esp-idf/en/stable/esp32c3/security/secure-boot-v2.html)。

#### 3.1.2 开源边界

| 内容                    | 公开情况                                            |
|:------------------------|:----------------------------------------------------|
| ESP-IDF SDK             | 公开，仓库标注 Apache-2.0；第三方组件需分别核对许可 |
| 第二阶段 Bootloader     | 公开源码                                            |
| Secure Boot V2 软件流程 | 公开源码及文档                                      |
| 签名、镜像处理工具      | 公开                                                |
| eFuse 驱动              | 公开                                                |
| 第一阶段 Boot ROM 源码  | 未公开                                              |
| 芯片 RTL                | 未公开                                              |

**\[分析结论\]** ESP32-C3 是我们最直接的单核 RISC-V Secure Boot 产品参考。它证明单核 CPU 可以执行启动验证流程，并由硬件密码模块加速 RSA/SHA 运算，不需要额外增加一颗安全 CPU。

但它不是完整 iRoT/安全飞地的等价物。尤其不能据此推断：当主 CPU 和普通 OS 已被完全攻破后，仍有一个独立安全执行实体能够继续提供可信服务。

### 3.2 Bouffalo Lab BL616CL：安全硬件组合值得参考

**\[官方资料\]** BL616CL 集成 32-bit RISC-V CPU，最高 320 MHz。厂商资料列出 Secure Boot、Anti-Rollback、TrustZone 隔离、OTFAD、PKA、AES、SHA、TRNG 和 1024-bit eFuse。

官方资料：

- [BL616CL 产品页](https://en.bouffalolab.com/product/?id=27&type=detail)
- [BouffaloSDK GitHub](https://github.com/bouffalolab/bouffalo_sdk)

#### 3.2.1 值得研究的安全能力

| 能力          | 厂商公开信息               | 对我们的研究价值       |
|:--------------|:---------------------------|:-----------------------|
| Secure Boot   | 支持固件签名验证和固件加密 | 启动链和镜像保护       |
| Anti-Rollback | 支持                       | 安全版本管理           |
| PKA           | RSA/ECC 加速               | 公钥密码硬件接口       |
| SHA           | SHA-1/224/256/384/512 等   | 固件摘要计算           |
| AES           | 多种 AES 模式              | 固件及数据加密         |
| TRNG          | 支持                       | 密钥生成所需熵源       |
| eFuse         | 1024 bit                   | 永久安全配置和密钥材料 |
| TrustZone     | 厂商标注支持               | 运行期安全隔离         |
| Secure Debug  | 支持                       | 生命周期和调试授权     |

#### 3.2.2 开源边界

BouffaloSDK 仓库标注 Apache-2.0，包含 BL616CL 的 SDK、外设驱动和安全外设驱动支持，例如 EFUSE、SEC_AES、SEC_SHA、SEC_TRNG、SEC_PKA。

但是：

- **\[产品实现\]** SDK 和相应驱动源码公开；
- **\[官方资料\]** 官方产品资料公开描述了 BL616CL 的安全功能；
- **\[待验证\]** 完整 Secure Boot ROM/boot2 验签实现是否有可修改的公开源码；
- **\[待验证\]** Anti-Rollback 的具体计数器布局、更新策略和失效处理；
- **\[待验证\]** Secure Debug 的认证协议和生命周期状态机。

**\[分析结论\]** BL616CL 适合研究 RISC-V SoC 的密码硬件组合、寄存器驱动和硬件安全功能；但目前不应把它当成已经确认可取得完整 Secure Boot 源码的参考实现。

**TrustZone 术语说明：** BL616CL 厂商资料将其能力描述为 “TrustZone support / sensitive SW isolation”。这只能证明厂商公开宣称具备相应隔离能力，不能据此认定其硬件机制、特权状态、异常模型和软件 ABI 与 Arm TrustZone-M 完全相同。具体隔离模型必须通过 BL616CL 芯片手册、SDK 和实测进一步确认。

### 3.3 其他 RISC-V 产品

ESP32-C2、ESP32-H2 等产品也提供单核 RISC-V 平台和 Secure Boot 能力，可以作为补充对照。它们的算法、芯片版本限制和密钥管理方式必须以对应型号的官方手册为准，不能把 ESP32-C3 的 RSA-3072 流程直接套用到所有 ESP32 型号。

### 3.4 非 RISC-V 商用方案：用于补充软件和产品设计经验

#### NXP LPC55S06

**\[官方资料\]** LPC55S06 使用单个 Cortex-M33 CPU。UM11424 明确列出 Secure Boot、RSA-2048/4096、SHA-256、X.509 证书、公钥撤销、PFR 中的 Root Key Table Hash、Image Key 撤销和 Anti-Rollback。

它还提供：

- CASPER 非对称密码协处理器；
- SHA 模块及专用 DMA；
- AES-256；
- PUF；
- TRNG；
- PRINCE Flash 实时加解密；
- ROM Secure Firmware Update API；
- Debug Authentication。

资料：

- [UM11424 LPC55S0x/LPC550x User Manual](https://www.nxp.com/docs/en/user-manual/UM11424.pdf)
- [LPC55S0x 产品页](https://www.nxp.com/products/LPC550x)
- [LPC55S06 SDK 文档](https://mcuxpresso.nxp.com/mcuxsdk/latest/boards/LPC/lpcxpresso55s06/index.html)

**注意：** LPC55S06 是 LPC55S0x 系列中的具体型号，不能把其他 LPC55S6x 型号的所有功能不加区分地套用到它。UM11424 是本型号功能核对的主要依据。

NXP 的 ROM API、手册和 SDK 可用于研究；ROM 内部实现不是一个可直接取得的完整开源 Boot ROM 工程。

#### STM32H5（以支持 STiRoT 的具体型号为准）

ST 的 STM32H5 安全启动体系提供：

- STiRoT：ST 提供的不可修改第一阶段；
- OEMiRoT：由 OEM 开发并通过硬件写保护等机制实现不可修改；
- STuRoT/OEMuRoT：可选的第二阶段更新式 Root of Trust；
- 单阶段或双阶段启动路径；
- TrustZone、生命周期和 Debug Authentication。

资料：

- [ST Secure Boot for STM32H5](https://wiki.st.com/stm32mcu/wiki/Security:Secure_Boot_for_STM32H5)
- [STM32Trust](https://www.st.com/content/st_com/en/ecosystems/stm32trust.html)
- [AN6007：STiRoT](https://www.st.com/content/st_com/en/technical-documents/an6007-getting-started-with-stirot-st-immutable-root-of-trust-for-stm32h5-mcus-stmicroelectronics.html)

**\[分析结论\]** STM32H5 适合参考 iRoT/uRoT 的职责划分、单阶段/双阶段启动、固件更新和生命周期管理；但它是 ARM 平台，不是 RISC-V 代码移植的直接对象。

### 3.5 市场方案横向比较：成熟度与借鉴价值

本表用于帮助选择研究对象，不代表不同产品具有相同的安全等级。成熟度、源码开放程度和可移植性是三个不同维度。

| 方案                 | 商用/项目成熟度                                      | 可公开研究的内容                                               | 最值得借鉴                                              | 不适合直接照搬                                                    |
|----------------------|------------------------------------------------------|----------------------------------------------------------------|---------------------------------------------------------|-------------------------------------------------------------------|
| ESP32-C3             | 已商用；Secure Boot V2 有官方文档和 SDK              | 第二阶段 Bootloader、签名工具、eFuse 驱动；第一阶段 ROM 不公开 | 单核 RISC-V 启动链、公钥摘要锚定、OTA 验证              | 第一阶段 ROM 闭源；Secure Boot V2 有 ECO3 版本限制                |
| BL616CL              | 已商用；官方产品资料和 SDK 可用                      | 安全外设驱动和部分启动软件；完整 ROM/boot2 验签源码待确认      | RISC-V 密码硬件组合、PKA/SHA/AES/TRNG/eFuse 接口        | 完整 Secure Boot 软件实现开放程度未确认；TrustZone 具体模型待核实 |
| NXP LPC55S06         | 已商用；用户手册和 SDK 资料较完整                    | Secure Boot 用户手册、ROM API、SDK、Host 工具                  | PFR、PUF、证书/密钥管理、Debug Authentication、固件更新 | ARM Cortex-M 平台；ROM 内部实现不能作为完整开源 ROM 直接移植      |
| STM32H5              | 已商用；官方安全软件生态成熟                         | STiRoT/OEMiRoT 软件包、配置工具和应用说明                      | iRoT/uRoT 职责、生命周期、更新和恢复流程                | ARM 平台；具体能力依赖型号和软件包配置                            |
| OpenTitan Earl Grey  | 开源参考 SoC，具有公开 RTL、固件和工具链             | ROM、ROM_EXT、Manifest、签名验证、Provisioning、硬件 IP        | 完整开源 Secure Boot 软件和硬件协同方式                 | 独立安全 MCU；ROM 依赖 Earl Grey 的 CPU/CSR/IP                    |
| OpenTitan Darjeeling | 集成式安全执行环境项目；具体成熟度按官方项目状态核实 | 安全子系统架构、硬件 IP 和相关软件                             | 主 SoC 内集成独立安全执行环境                           | 自带安全处理器，不符合当前“只保留一颗 CPU”的约束                  |
| OpenTitan Peppermint | 开发中的 iRoT；路线图不是产品交付承诺                | 顶层架构、RTL/软件随项目开发逐步公开                           | AON、安全服务、密钥管理和 SoC 集成方式                  | 自带 Ibex Dual Lockstep；不能当作原生单 CPU 参考实现              |

**选择建议：**

- 研究“单核 RISC-V 如何启动并验证固件”：优先 ESP32-C3。
- 研究“完整开源 Secure Boot 软件怎么实现”：优先 OpenTitan Earl Grey。
- 研究“RISC-V 密码加速器和驱动”：研究 BL616CL。
- 研究“密钥生命周期、Provisioning、Debug 和产品化”：补充 NXP LPC55S06、STM32H5。
- 研究“集成式 iRoT 的安全边界和 AON”：研究 Peppermint，但不要把它作为单 CPU 原样设计。

## 4. OpenTitan 架构：Earl Grey、Darjeeling、Peppermint 必须区分

OpenTitan 不是一个单一芯片，而是包含可复用安全 IP、软件、工具和多个 Top Level 的开源 Silicon Root of Trust 项目。

官方资料：

- [OpenTitan GitHub](https://github.com/lowRISC/opentitan)
- [OpenTitan Top Levels](https://opentitan.org/toplevels/index.html)
- [lowRISC Integrated Roots of Trust](https://lowrisc.org/integrated-root-of-trust/)
- [OpenTitan License](https://github.com/lowRISC/opentitan/blob/master/LICENSE)

OpenTitan 主仓库默认采用 Apache License 2.0；但具体目录、第三方组件和生成文件仍应逐项检查许可证及 NOTICE 要求。

### 4.1 Earl Grey：完整的独立安全 MCU / RoT 参考

Earl Grey 是独立安全 MCU 形态，包含 Ibex CPU、ROM、OTP、SRAM、非易失存储、密码学 IP、生命周期和安全告警模块。OpenTitan 官方 Secure Boot 概览文档目前标注为 **Pre-RFC**，其描述的是 Earl Grey 参考启动流程，不应误认为适用于所有 OpenTitan Top Level 的统一规范。

其公开参考固件包含：

```text
sw/device/silicon_creator/rom/
sw/device/silicon_creator/rom_ext/
sw/device/silicon_creator/lib/
```

参考启动链：

```mermaid
flowchart TB
    A["Reset"]
    B["ROM"]
    C["验证 ROM_EXT"]
    D["ROM_EXT"]
    E["验证 Silicon Owner 固件 / BL0"]
    F["BL0"]
    G["后续软件"]

    A --> B --> C --> D --> E --> F --> G
```

OpenTitan 文档将 ROM 描述为第一阶段不可修改代码，负责初始化、验证 ROM_EXT 并跳转；ROM_EXT 是第二阶段 Silicon Creator 代码。

值得研究的内容：

- ROM 的完整启动流程；
- ROM_EXT 的二级验证；
- Manifest 和签名格式；
- Silicon Creator / Silicon Owner 的信任关系；
- OTP 中的 Root Key；
- Boot Policy；
- 双 Slot 和 Boot Services；
- 密钥派生、DICE 和生命周期；
- Provisioning、签名和镜像工具。

**成熟度判断：** Earl Grey 是 OpenTitan 中具有较完整公开 RTL、参考固件和工具链的主要参考 Top Level。项目的硅实现/流片状态、量产部署范围与商用 MCU 的产品成熟度不是同一个指标；在没有具体官方证据时，不应把“有硅实现”表述成“已大规模商用”。它的 ROM 软件针对 Earl Grey 平台编写，不能直接假设可以在 N300 上不改动运行。

### 4.2 Darjeeling：集成式安全执行环境

Darjeeling 面向集成到较大型 SoC 内部的 Secure Execution Environment。

lowRISC 官方资料列出：

- Ibex CPU，双核 Lockstep 配置；
- ePMP；
- AES、HMAC、KMAC、CSRNG；
- Key Manager；
- OTBN；
- Lifecycle Controller；
- Alert Handler；
- Boot ROM；
- SCA/FI 加固密码库；
- PQC Secure Boot 相关实现。

Darjeeling 的目标不是单纯给主 CPU 增加几个密码加速器，而是在主 SoC 内集成一个可信执行实体。

**\[官方资料\]** lowRISC 表示 Darjeeling 已用于 Rivos 生产设备，但仍需要进一步设计验证。

资料：[Darjeeling and Peppermint Integrated Roots of Trust](https://lowrisc.org/integrated-root-of-trust/)

### 4.3 Peppermint：面向低面积、低功耗 SoC 的集成式 iRoT

这是本次研究最需要澄清的架构。

**\[官方资料\]** Peppermint 是集成到主 SoC 内部的 Integrated Root of Trust（iRoT）和 Secure Enclave，面向可穿戴设备、IoT 终端和 MCU 等面积、功耗受限的系统。

其目标包括：

- 成为主 SoC Secure Boot Chain 的第一个信任环节；
- 通过 Always-On（AON）电源域控制关键安全机制；
- 为主 SoC 提供按需密码服务，例如密钥生成、认证、Attestation 和 Sealing；
- 支持面向 CNSA 2.0 的 PQC 能力。

官方资料：

- [Peppermint Top Level](https://opentitan.org/toplevels/index.html)
- [lowRISC Integrated RoT](https://lowrisc.org/integrated-root-of-trust/)
- [OpenTitan Roadmap](https://opentitan.org/roadmap/)

#### 4.3.1 Peppermint 是否包含独立安全 CPU？

**包含。不能把 Peppermint 理解成“完全没有安全 CPU，只把密码模块挂到主 CPU 总线上”。**

**纠正此前讨论中的错误说法：** 之前曾把 Peppermint 描述成不需要专用安全 CPU、只需把模块挂到主 CPU 一侧；这与官方 Peppermint 框图不符。官方图明确画出了 Ibex Core 和 Dual Lockstep。Peppermint 是集成在主 SoC 内部的安全子系统，但仍保留自己的安全处理器。

官方 Peppermint 框图中明确包含：

- Ibex Core（RV32IMCB）；
- Dual Lockstep；
- ROM；
- OTP Controller；
- Main SRAM；
- OTBN；
- KMAC；
- HMAC；
- Key Manager DPE；
- Entropy Source / CSRNG / EDN；
- AES；
- DMA；
- Mailboxes；
- Debug Module；
- Lifecycle Controller；
- AON Crossbar；
- Alert Handler；
- Power Manager；
- Reset Manager；
- Clock Manager；
- Retention SRAM。

官方框图：[Peppermint Block Diagram](https://lowrisc.org/wp-content/uploads/2026/10/peppermint-800x459.png)

图中的 Ibex 是 Peppermint 自己的安全处理器，采用 Dual Lockstep 配置。它不是主 SoC CPU 的另一个名称，也不是主 CPU 执行 ROM 的表示。

Peppermint 与主 SoC 之间存在明确的系统连接，例如：

- 主 SoC 的 Memory Bus 与 Mailbox 接口；
- 主 SoC Alert 输入；
- Power Handshake；
- SoC CPU Reset；
- Clock/Reset 管理；
- Lifecycle Function Control；
- Debug Module Interface。

#### 4.3.2 Peppermint 为什么比 Darjeeling 更小？

lowRISC 官方说明，Peppermint 依赖主 SoC 已有的外围控制器和非易失存储控制器，不再完整复制这些控制器；同时实现自己的 AON 电源和时钟域，使大部分系统可以进入低功耗状态。

因此：

**Peppermint 的“小”主要来自复用主 SoC 的外围控制器和 NVM 控制器，并不意味着它移除了安全处理器。**

#### 4.3.3 Peppermint 与我们的单 CPU 目标有什么冲突？

我们的当前约束是：

- 只有一颗主 CPU；
- 希望通过密码加速器实现 Secure Boot；
- 不希望增加独立安全 CPU。

Peppermint 当前框图包含自己的 Ibex，因此不能直接作为“单 CPU 实现”的原样架构。

如果采用我们的目标，需要重新设计：

1. 移除 Peppermint 专用 Ibex；
2. 由 N300 主 CPU 执行 Boot ROM 和后续安全启动软件（需注意 OpenTitan `rom/` 原生面向 Ibex CSR、ePMP 及 OpenTitan 特定外设寄存器，移植到 N300 涉及指令集扩展、PMP/sMPU 与 IP 接口的跨架构重写，而非简单编译迁移）；
3. 重新定义主 CPU 与安全模块之间的访问控制；
4. 重新设计 OTP、ROM、SRAM、密码硬件的访问权限；
5. 重新评估原来依赖独立 Ibex 的安全隔离和故障处理机制；
6. 保留或裁剪 AON、Lifecycle、Alert、Reset、Key Manager 等模块。

这不是简单的模块搬迁，而是对 Peppermint 的信任边界和执行模型进行修改。

#### 4.3.4 Peppermint 的成熟度

截至 2026-12-15，lowRISC 路线图给出的目标是：

| 里程碑                 | 路线图时间 |
|:-----------------------|:-----------|
| Initial implementation | 2026 Q2–Q4 |
| Functionally complete  | 2027 Q2    |
| Mature                 | 2027       |

官方说明这些日期是规划，不是交付承诺。Peppermint 当前仍处于开发阶段，不能当作已经完成产品验证的成熟参考设计。

**结论：** Peppermint 是我们未来安全硬件架构的重要参考，但现阶段不应把它当作可直接移植的完整单 CPU Secure Boot 方案。

## 5. 哪些开源实现可以真正用于我们的研究？

必须把“开源硬件 IP”“开源启动软件”“开源 SDK 驱动”“不可修改 ROM”分开。

### 5.1 开源代码与资料对比

| 项目                 | 硬件 RTL        | Secure Boot 软件            | ROM 源码                    | Host 工具            | 许可/限制                              |
|:---------------------|:----------------|:----------------------------|:----------------------------|:---------------------|:---------------------------------------|
| OpenTitan Earl Grey  | 公开            | ROM/ROM_EXT 公开            | 参考 ROM 源码公开           | 公开                 | 主仓库 Apache-2.0，逐目录检查          |
| OpenTitan Peppermint | 逐步公开/开发中 | Peppermint 专属适配需确认   | 不能假设已成熟              | OpenTitan 工具可参考 | 当前仍在开发                           |
| ESP32-C3             | 未公开          | 第二阶段及相关验证流程公开  | 第一阶段 ROM 未公开         | ESP-IDF 工具公开     | ESP-IDF Apache-2.0，第三方依赖另查     |
| BL616CL              | 未确认公开      | 完整 Secure Boot 实现未确认 | 未确认                      | SDK 工具公开         | BouffaloSDK Apache-2.0，第三方依赖另查 |
| NXP LPC55S06         | 未公开          | SDK/ROM API 和文档公开      | ROM 内部实现不是公开源码    | MCUXpresso 工具      | 组件许可需逐项检查                     |
| STM32H5              | 未公开          | OEMiRoT/相关软件包可研究    | STiRoT 是不可修改的系统固件 | STM32Cube 工具       | 具体软件包许可需逐项检查               |

### 5.2 重点源码仓库

#### OpenTitan

仓库：[lowRISC/OpenTitan](https://github.com/lowRISC/opentitan)

重点目录：

| 路径                                 | 研究内容             |
|:-------------------------------------|:---------------------|
| `sw/device/silicon_creator/rom/`     | 第一阶段 ROM         |
| `sw/device/silicon_creator/rom_ext/` | 第二阶段 ROM_EXT     |
| `sw/device/silicon_creator/lib/`     | 安全启动公共库       |
| `hw/ip/otp_ctrl/`                    | OTP 控制器           |
| `hw/ip/keymgr/`                      | Key Manager          |
| `hw/ip/otbn/`                        | 大整数和公钥密码加速 |
| `hw/ip/kmac/`                        | KMAC                 |
| `hw/ip/aes/`                         | AES                  |
| `hw/ip/entropy_src/`                 | 熵源                 |
| `hw/ip/csrng/`                       | CSRNG                |
| `hw/ip/lc_ctrl/`                     | 生命周期控制         |
| `hw/ip/alert_handler/`               | 安全告警             |

说明：具体目录名称和 Peppermint 当前集成状态需要在实际 checkout 的代码版本中核对；不能因为 Earl Grey 存在某个 IP，就假设 Peppermint 已经完成相同集成。

#### ESP-IDF

仓库：[espressif/esp-idf](https://github.com/espressif/esp-idf)

重点研究：

- `components/bootloader_support/`
- `components/efuse/`
- `components/esptool_py/`
- Secure Boot V2 对应源码和镜像签名工具。

#### BouffaloSDK

仓库：[bouffalolab/bouffalo_sdk](https://github.com/bouffalolab/bouffalo_sdk)

重点研究：

- `drivers/lhal/`
- `drivers/soc/`
- EFUSE；
- SEC_AES；
- SEC_SHA；
- SEC_TRNG；
- SEC_PKA；
- BL616CL 的启动代码和工具链支持。

需要单独检查 boot2、ROM 和预编译库是否包含不可修改或未公开实现。

### 5.3 CPU、DMA 与总线访问保护机制不能混为一谈

| 机制                                          | 主要检查对象                          | 典型用途                                     | 需要避免的误解                          |
|-----------------------------------------------|---------------------------------------|----------------------------------------------|-----------------------------------------|
| PMP                                           | CPU 发出的物理内存访问                | 按 CPU 特权级和区域属性限制访问              | PMP 不是 DMA 防火墙                     |
| sPMP / Nuclei 文档中的 SMPU（具体命名依实现） | CPU 的特定特权模式访问                | 在基础 PMP 之外增加模式/安全域相关的访问限制 | 不能仅凭名称推断它等同于 Arm TrustZone  |
| IOPMP                                         | DMA 等 I/O 总线 Master 发出的访问     | 限制非 CPU Master 对内存/外设的访问          | CPU PMP 通常不会自动约束所有 DMA Master |
| Bus Firewall / Interconnect Protection        | 总线事务，可按 Master、地址、属性检查 | 在互连边界实施访问控制                       | 需要核对覆盖的 Master、端口和旁路路径   |

**N300 核实要求：** N300 具体型号、CPU 配置和 SoC 集成可能影响 PMP、sPMP/SMPU 的可用性。必须分别从 CPU 手册、N300 SoC 手册和 RTL 确认：实现了哪些机制、作用于哪些访问路径、复位默认权限是什么。不能把“有 sMPU”直接推导为“DMA 也受保护”；也不能假定已经存在 IOPMP，除非 RTL/手册明确证实。

### 5.4 OpenTitan 代码移植难度：按依赖层次拆分

“OpenTitan Secure Boot 是开源的”不等于“ROM 可以直接在 N300 编译运行”。移植工作至少分为以下层次：

| 层次         | 典型代码/依赖                                                | 移植工作                                       | 预估难度（定性） |
|--------------|--------------------------------------------------------------|------------------------------------------------|------------------|
| 算法与格式层 | Hash、RSA/ECDSA、Manifest 解析、签名格式                     | 算法库适配、数据格式兼容、测试向量验证         | 低到中           |
| CPU 架构层   | Reset 入口、CSR、异常/中断、特权模式、PMP/ePMP               | 替换启动汇编、CSR 访问、异常入口和内存保护配置 | 中到高           |
| SoC 平台层   | OTP、Flash、SRAM、时钟、复位、密码 IP、生命周期控制器        | 重写或适配 HAL/驱动，重新定义硬件错误处理      | 高               |
| 安全策略层   | Root Key、Key Version、Key Revocation、Boot Policy、Rollback | 对齐 N300 OTP 布局、启动存储布局和生命周期策略 | 高               |
| 量产工具层   | 镜像打包、签名、Provisioning、烧录和更新工具                 | 修改镜像配置、生产流程和密钥注入流程           | 中到高           |

**建议的复用策略：** 优先复用算法、Manifest/签名格式和经测试的通用逻辑；CPU 启动层、平台驱动和安全策略必须以 N300 的硬件能力重新适配。每项复用都要通过代码差异分析和测试证明，不能仅凭目录名称判断可复用。

## 6. 方案比较：我们到底应该参考哪种架构？

### 6.1 三种架构的差异

| 维度                          | 单 CPU Secure Boot           | Peppermint iRoT              | Darjeeling 集成安全环境 |
|:------------------------------|:-----------------------------|:-----------------------------|:------------------------|
| CPU                           | 主 SoC CPU                   | 专用 Ibex 安全 CPU           | 专用 Ibex 安全 CPU      |
| 安全启动执行者                | 主 CPU 的 ROM                | Peppermint 安全处理器        | Darjeeling 安全处理器   |
| 密码加速                      | SoC 内部加速器               | 安全子系统密码 IP            | 安全子系统密码 IP       |
| 安全密钥管理                  | OTP/eFuse + 可选 Key Manager | Key Manager DPE 等           | Key Manager 等          |
| AON 安全控制                  | 需自行设计                   | 有                           | 依集成架构设计          |
| 主 CPU 被攻破后的独立安全执行 | 不具备独立 CPU 隔离          | 可以提供独立执行边界         | 可以提供独立执行边界    |
| 面积/功耗                     | 通常较低                     | 面向受限 SoC 优化            | 面向更复杂 SoC          |
| 适合目标                      | 启动验证、基础安全           | 集成式 iRoT + Secure Enclave | SoC 安全执行环境        |

注意：“独立安全 CPU”不自动等于所有安全服务都安全。仍然需要安全总线、密钥隔离、权限控制、故障处理和经过验证的安全软件。

### 6.2 我们当前的推荐方向

**\[分析结论\]** 在“只有一颗 CPU，主要目标是 Secure Boot”的前提下，建议先走单 CPU Host-CPU Root of Trust 路线：

- 启动流程参考 ESP32-C3；
- 开源启动软件参考 OpenTitan Earl Grey ROM/ROM_EXT；
- 密钥、生命周期、AON 和安全监控参考 Peppermint；
- RISC-V 密码硬件驱动参考 BL616CL；
- 固件更新和产品化机制参考 NXP LPC55S06、STM32H5。

建议的目标架构：

```mermaid
flowchart TB
    A["Reset"]
    B["主 CPU：不可修改 Boot ROM"]
    C["OTP / eFuse：Root Key Hash、Lifecycle、版本策略"]
    D["SHA / RSA / ECC 硬件加速"]
    E{"签名、版本和策略验证通过？"}
    F["验证下一阶段 Bootloader"]
    G["验证 OS / Application"]
    H["允许执行"]
    X["拒绝启动 / 安全恢复"]
    M["Debug / sMPU / Alert / Reset"]

    A --> B
    B --> C
    B --> D
    C --> E
    D --> E
    E -->|是| F --> G --> H
    E -->|否| X
    M --- B
    M --- E
```

这个架构表示“由主 CPU 执行启动软件、由安全硬件协助验证”。它不表示仅靠密码加速器就能获得 Peppermint 的全部安全隔离能力。

### 6.3 单 CPU 方案的安全边界

单 CPU 方案可以实现：

- 复位后验证启动镜像；
- 阻止未签名或签名错误的代码执行；
- 防止回滚到低安全版本；
- 控制调试接口；
- 通过 PMP/sPMP/SMPU 等硬件访问控制机制限制 CPU 访问；如果要形成 TEE，还必须定义可信执行环境、入口出口、可信软件、资源隔离和密钥服务等完整机制；
- 通过硬件密钥通路避免密钥明文暴露给普通软件（前提是硬件支持）。

但如果唯一 CPU 已经被攻击者完全控制，且没有独立安全执行环境，攻击者可能滥用 CPU 所能访问的安全服务。

**概念边界：** PMP/sPMP/SMPU 是访问控制机制；TEE 是由硬件隔离、可信软件、调用接口、状态管理和安全策略共同构成的执行环境。具备某种 MPU/PMP 并不自动意味着已经实现 TEE。还要分别检查 CPU 访问、DMA/其他总线 Master 访问、Debug 和异常路径是否处于同一安全边界内。

因此必须区分两个目标：

1. **Secure Boot：** 保证启动的代码经过授权。
2. **Runtime Security：** OS 运行后，主 CPU 被攻破时仍能保护私钥并提供可信安全服务。

第二个目标比 Secure Boot 更强，可能需要硬件强制隔离的 Secure World、Key Sideload、独立安全处理器或其他可信执行环境设计。

### 6.4 Root Key、Root Public Key Hash 与签名私钥的区别

当前文档中的 Root Key、Root Key Hash、Intermediate Key 和 Image Key 不能混用。以下是公钥签名启动链的一种典型设计；具体产品可能采用不同层级和存储策略。

| 名称                             | 典型持有方/存储位置               | 用途                                     | 是否应放在芯片可读 OTP 中                      |
|----------------------------------|-----------------------------------|------------------------------------------|------------------------------------------------|
| Root Public Key（公钥）          | 芯片验证端，或由 OTP 中的摘要授权 | 验证 Root 直接签发的下一级公钥/证书      | 可存公钥，也可只存其摘要，取决于设计           |
| Root Public Key Hash（公钥摘要） | OTP/eFuse                         | 作为不可变信任锚，确认待用公钥是否被授权 | 常见做法是存储摘要                             |
| Root Private Signing Key（私钥） | 离线签名环境/HSM                  | 对下一级公钥或镜像签名                   | **不应写入普通芯片 OTP，也不应由设备软件读取** |
| Intermediate / Image Public Key  | Manifest、证书或签名块            | 验证固件镜像签名                         | 可以随镜像提供，但必须由 Root 信任链授权       |
| Device Secret                    | OTP、PUF 或硬件 Key Manager       | 设备身份、密钥派生、数据加密等           | 应通过受控硬件路径使用，避免明文暴露           |

典型验证数据流：

```mermaid
flowchart TB
    A["OTP：Root Public Key Hash"]
    B["Manifest：待验证的公钥 + 镜像摘要 + 签名"]
    C["计算 Manifest 公钥摘要"]
    D{"公钥摘要是否等于 OTP 授权摘要？"}
    E["使用已授权公钥验证镜像签名"]
    F{"签名验证通过？"}
    G["允许进入下一启动阶段"]
    X["拒绝启动"]

    A --> D
    B --> C --> D
    D -->|否| X
    D -->|是| E --> F
    F -->|是| G
    F -->|否| X
```

要点：

1. OTP 中保存 Root Public Key Hash，并不意味着芯片保存了签名私钥。
2. 设备启动时先确认 Manifest 中的公钥受 Root 信任锚授权，再用该公钥验证镜像签名。
3. 私钥通常保存在离线签名设施或 HSM 中；设备端只执行验签。
4. Device Secret 与固件签名私钥是不同用途的密钥，不能混称为 Root Key。
5. 公钥撤销、密钥轮换和版本防回滚需要单独定义状态存储和更新规则。

ESP32-C3 Secure Boot V2 是一个可研究的实例：签名块包含 RSA 公钥和镜像签名，eFuse 保存公钥摘要；设备使用 eFuse 中的摘要建立公钥授权关系。

## 7. 未来研究计划

研究计划按照“建立市场基线 → OpenTitan 源码研究与 N300 硬件盘点并行 → 定义架构 → 软件移植 → 安全验证”的顺序推进。

**执行调整：P1 与 P2 应并行开展。** P1 研究 OpenTitan 每个模块的真实软件/硬件依赖；P2 同步盘点 N300 是否已有等效能力。这样可以避免先完整研究一套与 N300 差异过大的硬件，再回头发现大量模块不可复用。P1/P2 的阶段输出汇总后，才进入 P3 架构决策。

### P0：建立市场和架构基线

**目标：** 不再混淆单 CPU、集成式 iRoT 和独立安全芯片。

| 任务 | 研究对象                        | 预期输出                       |
|:-----|:--------------------------------|:-------------------------------|
| P0.1 | ESP32-C3                        | 单核 RISC-V Secure Boot 流程图 |
| P0.2 | BL616CL                         | 密码硬件和驱动能力表           |
| P0.3 | NXP LPC55S06                    | 完整商用 Secure Boot 能力对照  |
| P0.4 | STM32H5                         | iRoT/uRoT 和更新机制对照       |
| P0.5 | Earl Grey/Darjeeling/Peppermint | OpenTitan 顶层架构对比         |

**完成标准：** 每个产品都明确 CPU 数量、启动执行者、信任根位置、密码硬件、代码开放范围和产品成熟度。

### P1：源码级研究 OpenTitan Secure Boot

**目标：** 搞清楚一套完整开源 Secure Boot 软件如何工作。

研究顺序：

1. `rom/`：复位入口、平台初始化、Root Key 读取、ROM_EXT 验签；
2. `sigverify/`：Manifest、公钥选择、Hash、签名验证；
3. `rom_ext/`：二级启动、BL0 验证和启动策略；
4. `bootpolicy/`：启动 Slot、尝试次数和恢复策略；
5. `keymgr/` 与 DICE：密钥派生、身份链和版本绑定；
6. `otp_ctrl/` 与 Lifecycle：生产配置、密钥状态和生命周期；
7. Host 工具：镜像生成、签名、Provisioning。

**完成标准：** 画出 ROM → ROM_EXT → BL0 的完整调用关系图；每一步标明调用函数、硬件依赖、输入数据、输出和失败行为。

### P2：盘点 N300 已有硬件能力

**目标：** 确定哪些模块可以复用，哪些必须新增。

| 硬件能力                   | 必须确认的内容                                                                                           |
|:---------------------------|:---------------------------------------------------------------------------------------------------------|
| Boot ROM                   | 容量、启动入口、是否可修改、是否有安全启动代码                                                           |
| OTP/eFuse                  | 容量、读写权限、锁定方式、生命周期字段                                                                   |
| CPU                        | M/S/U 特权模式、CSR、异常/中断入口、Reset 行为                                                           |
| PMP                        | CPU 物理地址访问保护、Region 数量、权限、锁定和优先级                                                    |
| sPMP / SMPU                | 是否实现、作用的特权模式/安全状态、与 PMP 的检查顺序和覆盖范围                                           |
| SHA                        | 算法、DMA、吞吐、结果寄存器保护                                                                          |
| RSA/ECC                    | 算法、密钥长度、硬件加速能力                                                                             |
| AES                        | 算法模式、密钥输入路径、Key Sideload                                                                     |
| TRNG                       | 熵源、健康检测、CSRNG 是否存在                                                                           |
| Flash                      | XIP、加密、写保护、更新 Slot                                                                             |
| DMA / IOPMP / Bus Firewall | 每个非 CPU Master 的访问路径；是否有 IOPMP/防火墙；是否能访问安全 SRAM、OTP 或密码模块；是否存在绕过路径 |
| Debug                      | JTAG/SWD 生命周期控制、认证机制                                                                          |
| AON                        | Alert、Reset、Clock、Power、Watchdog                                                                     |

**完成标准：** 建立 N300 现有硬件能力矩阵，所有未确认项标记为“待 RTL/手册/实测验证”。

### P3：定义 N300 单 CPU Secure Boot 架构

**目标：** 将市场产品和 OpenTitan 的机制转化为 N300 的架构规范。

需要明确：

- ROM、Bootloader、OS 的启动链；
- Root Key、Intermediate Key、Image Key 层次；
- RSA/ECDSA 算法及密钥长度；
- Hash 算法；
- Manifest 格式；
- 公钥授权、撤销和轮换；
- Anti-Rollback 计数器；
- OTP Provisioning；
- 固件双 Slot 和恢复流程；
- Debug Authentication；
- sMPU 权限切换；
- 密码硬件访问控制；
- 密钥是否可以通过 Key Sideload 使用；
- 验证失败时的处理和告警。

**完成标准：** 形成一份独立的 Secure Boot Architecture Specification，并明确每项机制对应的硬件、ROM 软件和 PC 工具。

### P4：软件移植和工具链

**目标：** 构建可以在 N300 上运行的 Secure Boot 软件参考实现。

建议分层：

```text
N300 Secure Boot Software
|
+-- Boot ROM
|   +-- Reset / Platform Init
|   +-- OTP / Lifecycle Init
|   +-- Signature Verification
|   +-- Boot Policy
|
+-- ROM Extension / Bootloader
|   +-- Image Verification
|   +-- Anti-Rollback
|   +-- Firmware Update
|   +-- Recovery
|
+-- Platform HAL
|   +-- OTP HAL
|   +-- SHA / RSA / ECC HAL
|   +-- Flash HAL
|   +-- sMPU HAL
|   +-- Debug / Lifecycle HAL
|
+-- Host Tools
    +-- Key Generation
    +-- Image / Manifest Generation
    +-- Signing
    +-- Provisioning
    +-- Update Package
```

**完成标准：** 能够从 PC 端生成签名镜像，烧录到 N300，复位后由 ROM 验证，并在验证失败时拒绝执行。

### P5：安全验证

至少覆盖：

| 测试类别   | 测试内容                       |
|:-----------|:-------------------------------|
| 签名验证   | 正确签名、错误签名、错误公钥   |
| 镜像完整性 | 修改 Header、Code、Manifest    |
| Root Key   | 未授权密钥、密钥撤销           |
| 防回滚     | 低版本镜像、计数器异常         |
| 更新       | 下载中断、掉电、切换 Slot 失败 |
| 生命周期   | DEV、PROD、RMA 状态转换        |
| Debug      | 量产状态下非法 Debug 访问      |
| DMA/总线   | 未授权 Master 访问安全区域     |
| 内存保护   | 未验证代码执行、权限越界       |
| 故障处理   | 验证异常、超时、复位和告警     |

还需根据产品威胁模型评估侧信道分析、故障注入和形式化验证需求。不能把功能测试通过等同于达到安全认证要求。

## 8. 当前结论与待决策事项

### 8.1 已形成的结论

1. 单 CPU Secure Boot 是成熟的商用路线，ESP32-C3 是直接的单核 RISC-V 参考产品。
2. BL616CL 的安全硬件组合和公开驱动值得研究，但完整 Secure Boot ROM/boot2 实现的源码开放情况仍待确认。
3. OpenTitan Earl Grey 有公开的 ROM、ROM_EXT 和安全启动参考软件，是我们进行源码级研究的首选。
4. Peppermint 是集成式 iRoT，但官方框图包含独立 Ibex Dual Lockstep 安全处理器；它不是原生单 CPU 方案。
5. Peppermint 的价值在于安全硬件、AON、密钥管理和 SoC 集成架构，不是直接提供一个可以原样搬到 N300 的单核 Secure Boot 软件包。
6. NXP LPC55S06 和 STM32H5 可以补充成熟商用产品在证书、Provisioning、固件更新、生命周期和 Debug 管理方面的经验。
7. 单 CPU Secure Boot 与主 CPU 被攻破后仍能独立提供安全服务，是两个不同安全目标。

### 8.2 当前推荐

**推荐研究组合：**

| 目标                      | 首选参考               |
|:--------------------------|:-----------------------|
| 单核 RISC-V 启动链        | ESP32-C3               |
| 完整开源 Secure Boot 软件 | OpenTitan Earl Grey    |
| 集成式 iRoT 硬件设计      | OpenTitan Peppermint   |
| 更完整的集成安全执行环境  | OpenTitan Darjeeling   |
| RISC-V 密码硬件驱动       | Bouffalo BL616CL       |
| 商用密钥、证书和更新经验  | NXP LPC55S06 / STM32H5 |

**当前不建议直接复制 Peppermint 的完整 Top Level。** 我们应该先建立单 CPU Host-CPU Root of Trust，再选择性吸收 Peppermint 的 OTP、Key Manager、Crypto、Lifecycle、Alert、AON 等机制。

### 8.3 尚未决策的问题

| 编号 | 待决策事项                                                | 为什么重要                     |
|:-----|:----------------------------------------------------------|:-------------------------------|
| D1   | 是否只要求 Secure Boot，还是要求 OS 被攻破后仍保护私钥？  | 决定是否需要独立安全执行实体   |
| D2   | N300 是否已有不可修改 Boot ROM？                          | 决定信任链的第一阶段           |
| D3   | 现有 OTP 是否能保存 Root Key Hash、生命周期和防回滚信息？ | 决定是否需要扩展 OTP           |
| D4   | 是否已有 RSA/ECC 加速器？                                 | 决定密码硬件新增范围           |
| D5   | 是否需要 Key Sideload？                                   | 决定密钥是否暴露给主 CPU       |
| D6   | sMPU 是否能在启动阶段强制保护 ROM、OTP 和安全外设？       | 决定单 CPU 的硬件隔离能力      |
| D7   | 是否要求双 Slot、掉电恢复和现场固件更新？                 | 决定 Boot Policy 和 Flash 布局 |
| D8   | 采用 RSA 还是 ECDSA，是否考虑 PQC？                       | 影响算法、加速器和镜像格式     |

## 9. 参考资料索引

### OpenTitan / lowRISC

1. [OpenTitan GitHub](https://github.com/lowRISC/opentitan)
2. [OpenTitan Top Levels](https://opentitan.org/toplevels/index.html)
3. [Peppermint / Darjeeling Integrated RoT](https://lowrisc.org/integrated-root-of-trust/)
4. [OpenTitan Secure Boot Specification](https://opentitan.org/book/doc/security/specs/secure_boot/)
5. [OpenTitan Device Software](https://opentitan.org/book/sw/device/index.html)
6. [OpenTitan ROM](https://opentitan.org/book/sw/device/silicon_creator/rom/)
7. [OpenTitan Roadmap](https://opentitan.org/roadmap/)
8. [OpenTitan License](https://github.com/lowRISC/opentitan/blob/master/LICENSE)

### RISC-V 商用产品

9. [ESP32-C3 Product](https://www.espressif.com/products/socs/esp32-c3)
10. [ESP32-C3 Secure Boot V2（ECO3 起支持）](https://docs.espressif.com/projects/esp-idf/en/stable/esp32c3/security/secure-boot-v2.html)
11. [ESP-IDF GitHub](https://github.com/espressif/esp-idf)
12. [BL616CL Product（官方产品资料）](https://en.bouffalolab.com/product/?id=27&type=detail)
13. [BouffaloSDK GitHub](https://github.com/bouffalolab/bouffalo_sdk)

### ARM 商用产品参考

14. [NXP LPC55S0x/LPC550x UM11424](https://www.nxp.com/docs/en/user-manual/UM11424.pdf)
15. [NXP LPC550x Product Page](https://www.nxp.com/products/LPC550x)
16. [STM32H5 Secure Boot](https://wiki.st.com/stm32mcu/wiki/Security:Secure_Boot_for_STM32H5)
17. [STM32Trust](https://www.st.com/content/st_com/en/ecosystems/stm32trust.html)

### RISC-V 平台规范

18. [RISC-V Specifications](https://docs.riscv.org/)
19. [RISC-V Profiles](https://github.com/riscv/riscv-profiles)
20. [RISC-V Server Platform](https://docs.riscv.org/reference/server-platform/server_platform_intro.html)

## 10. 文档使用原则

后续每次增加研究内容时：

1. 先明确讨论的是单 CPU Secure Boot、集成式 iRoT，还是独立安全处理器架构。
2. 先确认官方资料和源码，再写结论。
3. 事实、分析推断和待验证项必须分开标记。
4. 不把产品宣传页的功能列表当作完整实现细节。
5. 不把 SDK 开源等同于 ROM 或芯片 RTL 开源。
6. 不把 Peppermint 的架构图和 Earl Grey 的 Secure Boot 软件实现混为一谈。
7. 新增内容必须注明源码目录、文档章节或官方资料链接。
8. 未来研究应优先形成可复现的源码分析、启动流程图、硬件依赖表和测试用例，而不是只做概念介绍。

## 11. 相关 Wiki

- [《Arm Platform Security Boot Guide（DEN 0072）原理概要》](./Arm_Platform_Security_Boot_Guide_Overview.md)
- [《RISC-V Secure Boot 架构与 Arm PSG 机制映射》](./RISC-V-Secure-Boot-Architecture-Mapping.md)
- [《N300 Secure Boot 设计参考》](./N300-Secure-Boot-Design-Reference.md)
- [《SoC 安全架构类型与设计策略》](./SoC-Security-Architecture-Types-and-Design-Strategy.md)
