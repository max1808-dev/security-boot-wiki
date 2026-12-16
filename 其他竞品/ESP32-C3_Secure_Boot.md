# ESP32-C3 Secure Boot v2 技术 Wiki

> 版本：3.0（技术机制深化与验证规格版） · 日期：2026-12-16  
> 对象：ESP32-C3（ECO3 / revision v0.3 及以后）  
> 文档基线：ESP-IDF v6.1.1（固定公开文档）、ESP32-C3 TRM v1.4、Datasheet 和官方安全公告。  
> 定位：厂商机制研究 + 自研 MCU 安全架构设计输入；不是乐鑫官方 RTL 规格、量产烧写指导书或安全认证。已对部分公开签名工具源码及 TRM 寄存器进行核对，并完成独立主机密码学自检；尚未进行固定 IDF tag 的全量审计、ROM 反汇编、RTL 检查或实物测试。

## 修订记录与结论

| V1.0 的评审问题 | V2.0 修订 |
|---|---|
| 威胁模型分散 | 建立安全目标、不变量与威胁编号，并与需求/测试追踪 |
| 空根摘要槽描述不充分 | 明确默认撤销、例外配置、逻辑状态及风险 |
| Bootloader 更新及 Flash 资产边界不清 | 区分官方工厂预签名策略与 Unsafe Update，给出 Flash 示例及分区保护清单 |
| OTP 及量产流程不够具体 | 补充关键位偏移、共享写保护组、外部/首次启动流程差异及不可逆状态检查点 |
| 硬件与 ROM 分工不足 | 给出候选接口、异常约束、Boot ROM 概念状态机、交接合同与性能待填项 |
| 测试缺少需求追踪、引用可能漂移 | 以固定 IDF 文档版为基线，新增交叉追踪矩阵及官方来源 |

阅读方式：Part I–III 是架构核心；Part IV–V 讨论生产、密钥及升级；Part VI 是配套安全机制，防止再次混淆 Secure Boot 与运行时保护；Part VII 用于工程评审和验收规划。

**证据分类**：标记“官方”意味着有公开文档具体支持；“分析”是基于已公开功能的推导；“建议/自研”是候选设计，并非 C3 内部实现；“待确认”表示仍需源码、RTL、芯片或实测证明。图中架构、状态机及接口合同均为明确标注的逻辑模型。不要将参考值当作量产配置或测试通过证据。

### V3.0 Review 闭环

| Review ID | 修订内容 | 证据状态 |
|---|---|---|
| RV-01 | Secure Padding、签名后剩余空间、分区容量及例外 | 固定 IDF 文档 R1/R19/R22；§5.3、5.5 |
| RV-02 | Montgomery、字节序、CRC、PSS 验证及测试向量 | TRM/RFC 及签名工具公开源码 R24；§5.6–5.9 |
| RV-03 | 物理块/逻辑槽/签名块/现役密钥解耦、重复摘要 | 官方规则 + 明确的自研约束；§1.2、8.7 |
| RV-04 | eFuse 读回寄存器、错误报告、控制路径、RD_DIS 例外 | TRM/R4/R22；§4.6–4.9；内部时序待确认 |
| RV-05 | ROM 入口、装载边界、验签接口和失败处理 | §6.5–6.7；公开行为与候选规格分开，ROM 内部未审计 |
| RV-06 | OTA 状态及不可逆版本/撤销提交 | 固定 OTA API R5；§9.6 |
| RV-07 | 构建、远程签发、HSM、生产交付 | R1/R25；§8.8 |
| RV-08 | Kconfig、eFuse、API 配置追踪 | R1/R4/R5/R22；§13.5 |
| RV-09 | 可执行主机自检与芯片测试计划、测试证据 | §14.4–14.6；主机已执行，芯片待执行 |

**证据粒度**：D=官方文档；S=可阅读公开源码（须注明版本或分支）；M=数学/规范推导；H=主机自检；P=候选设计；U=尚未证实。R24 为查询时的公开 master 分支，不能代替固定版本源码审计。实际固定 tag 源码未成功取得，本版不伪造其函数调用链。TRM v1.4 的开头章节列表与正文个别章节号不一致，引用以正文标题、节名及页码为准（SHA 正文 Ch.21、RSA Ch.20）。

## 目录

**Part I — Security Architecture | 安全架构**
- [01. 范围与术语](#01-scope)
- [02. 信任根及完整启动链](#02-trust-chain)

**Part II — Hardware Architecture | 硬件架构**
- [03. 硬件模块清单及架构需求](#12-hardware)
- [04. eFuse 布局与访问权限](#04-efuse)

**Part III — Boot ROM Architecture | 启动 ROM 与镜像**
- [05. RSA-PSS 和镜像签名格式](#03-signature)
- [06. Boot ROM、镜像装载及安全状态机](#06-rom-flow)

**Part IV — Device Lifecycle & Key Management | 生命周期及密钥**
- [07. 首次上电与安全初始化](#06-provisioning)
- [08. 多公钥选择、撤销及轮换](#05-keys)

**Part V — Secure Firmware Update | 安全升级**
- [09. OTA、回滚与防降级](#07-ota)

**Part VI — Security Hardening | 安全加固**
- [10. Flash Encryption](#08-encryption)
- [11. JTAG、下载模式及其他启动入口](#09-debug)
- [12. PMP、PMS、World Controller 与 ePMP](#10-memory)
- [13. 故障注入防护及安全边界](#11-fault)

**Part VII — Verification & References | 验证与资料**
- [14. 验收测试及待确认事项](#13-test)
- [15. 官方参考资料](#14-references)

---


# Part I — Security Architecture | 安全架构

<a id="01-scope"></a>
## 01. 范围与术语

Secure Boot v2 是乐鑫的一套安全启动实现及镜像签名方案，不是独立的行业统一标准。其 RSA-PSS 使用 RFC 8017 定义的密码算法；SHA-256 属于 FIPS 180 系列规范。[R1]、[R13]、[R14]

UEFI 是 PC/服务器领域常见的固件接口规范，包含 Secure Boot 相关机制。它不等于乐鑫 Secure Boot v2；ESP32-C3 不需要 UEFI 才能实现安全启动。

| 概念 | 含义 | 信任目标 |
|---|---|---|
| Secure Boot | 按启动策略验证固件签名 | 固件真实性及启动时完整性 |
| RoT (Root of Trust) | 信任根 | 不可篡改的初始代码和可信配置 |
| Boot ROM | 一级启动代码 | 启动信任链的起点 |
| Bootloader | 可更新的二级启动代码 | 验证并选择 App |
| OTP/eFuse | 一次性可编程数据存储 | 根公钥摘要、安全状态及版本等 |
| Flash Encryption | Flash 数据加密 | 存储机密性，不等于签名认证 |
| Anti-Rollback | 最低安全版本限制 | 阻止低安全版本 App 启动 |
| OTA | 在线固件更新 | 下载、验签及安全切换 |
| PMS | 乐鑫权限控制模块 | CPU、GDMA 等相关资源访问控制 |
| PMP / Smepmp | RISC-V 物理内存保护及增强扩展 | CPU 物理地址权限 |

**官方**：本文限定 ESP32-C3 的 RSA 版 Secure Boot v2；ESP32-C3 自 ECO3 起支持该方案。不要把其他 ESP32 系列的 RSA/ECDSA、eFuse 字段或版本容量直接套用到 C3。[R1]

### 1.1 安全目标、威胁及非目标（架构分析）

假定攻击者可以控制网络输入、修改外部 Flash 内容、提供畸形镜像，或者获得产品暴露的维护接口；更强的物理攻击者还可能操纵供电、时钟或进行侧信道分析。后两类防护能力须独立评估。工厂可信主机、签名私钥和芯片的不可变启动逻辑是初始信任假设；不能通过首次未受保护的 Flash 固件自行证明这一假设。

| 威胁 ID | 威胁 / 资产 | 主要控制 | 残余风险 / 非目标 |
|---|---|---|---|
| TH-01 | 未授权 Bootloader、App | ROM / 二级 Bootloader 验签 | ROM 漏洞、故障注入、已签名但有漏洞的代码 |
| TH-02 | 根摘要被改写或新增信任根 | OTP 写保护、Key Purpose 固定、空槽撤销 | 配置顺序错误；量产前的信任根尚未建立 |
| TH-03 | 签名私钥泄露 | 根密钥独立保管、可信替代 Key、撤销 | 撤销生效之前仍可信；所有可信私钥泄露不能靠同一策略恢复 |
| TH-04 | 已签名旧版本重放 | App Anti-Rollback；独立 Bootloader 版本策略 | 版本相同的旧 App、未覆盖的 Bootloader |
| TH-05 | Flash 明文泄露 | Flash Encryption（选配但量产推荐） | XTS 不提供数据认证；运行软件可能读到明文 |
| TH-06 | 非授权调试及下载 | JTAG / Download / Direct Boot 控制 | 受限写擦除导致拒绝服务、维护认证管理 |
| TH-07 | 下载失败、掉电或错误烧写 | A/B、检查点、工厂回读及恢复策略 | eFuse 不可逆；Bootloader 更新不是天然原子的 |
| TH-08 | 运行时代码或数据受到篡改 | 按需 ePMP/PMS、DMA 与 Flash 权限控制 | 验签不是持续的执行完整性保护 |
| TH-09 | CPA、FI 等强物理攻击 | 专项硬件与软件加固、设备级物理防护 | C3 已有官方公告；不宣称具备完整抗物理攻击能力 |

### 1.2 安全不变量（自研设计验收目标）

| ID | 约束 |
|---|---|
| INV-01 | 强制 Secure Boot 已启用时，未经当前有效信任根认证的 Bootloader 不应获得正常启动执行权。 |
| INV-02 | 任一用于启动验签的公钥必须与至少一个已配置、未撤销且符合用途的可信根摘要匹配；自研量产策略另禁止重复摘要或重复用途，不将此附加规则视为 C3 ROM 已实现。 |
| INV-03 | 信任根撤销、根摘要保护和最低安全版本等不可逆状态不得被非授权清除或回退。 |
| INV-04 | 已确认启用的安全策略不得因普通复位、非法镜像或升级失败自动降级成非安全启动。 |
| INV-05 | 验证失败和没有可启动分区属于失败状态，而不是接受未认证镜像的理由；恢复路径也必须按威胁模型受控。 |
| INV-06 | eFuse Key、App 数据、运行时权限和调试入口各自的授权语义必须独立定义。 |

这些是可测试的设计目标，不是对 C3 所有物理攻击情况下的保证。后续章节引用相应官方依据，并对自研策略注明建议属性。

<a id="02-trust-chain"></a>
## 02. 信任根及完整启动链

### 2.1 启动信任链

```text
芯片复位
    │
    ▼
Mask ROM（不可修改的一级 Bootloader） ◄── eFuse：可信公钥摘要、使能、撤销状态
    │ 验证二级 Bootloader 的签名
    ▼
二级 Bootloader（Flash）
    │ 选择 App，验证其签名；如启用，再检查安全版本及 OTA 状态
    ▼
App（Flash）
    │ 运行时及 OTA 更新机制
    ▼
应用服务
```

**使能条件（官方）**：复位后 ROM 先依据 `SECURE_BOOT_EN` 判断是否强制安全启动；尚未使能时进入普通启动路径。上图仅表示已配置并启用 Secure Boot 的正常启动链。[R1]

ROM 是初始信任代码，不需要再由本启动链中的某个 Flash 镜像签名。根公钥摘要保存在芯片内；可变的完整公钥和签名附在待验证镜像后。ROM 与二级 Bootloader 的职责不同：前者检验二级 Bootloader，后者检验 App。OTA 过程中 App 也会对新镜像进行验证；重启后 Bootloader 仍会独立验证。[R1]

### 2.2 为什么只把公钥摘要放在 eFuse？

准确表述是：**eFuse 保存公钥相关数据的 SHA-256 摘要；完整公钥仍然存于 Flash 镜像的 Signature Block 中。** 不是只使用 Hash 就能做 RSA 验签。

验证过程：

1. 从签名块取出完整公钥参数及预计算值。
2. 计算这些指定字节的 SHA-256，与芯片内有效且未撤销的可信摘要比较。
3. 匹配成功后，该公钥才具有本设备的信任资格。
4. 计算待验证镜像的 SHA-256，并检查签名块里的镜像摘要。
5. 使用已确认可信的完整公钥进行 RSA-PSS 验签。
6. 所有启动条件满足后方可执行该镜像。

RSA-3072 公钥的模数为 384 bytes，另有指数及加速器预计算值。使用 32-byte 摘要作为设备根信任标识，可以减少 OTP 容量占用；公钥本身不需要保密。签名私钥始终由固件签发主体在设备外保管。[R1]

**安全边界**：摘要匹配仅认证公钥身份，镜像签名才认证固件内容。CRC32 检查也不替代密码学验证。若启用 Secure Boot 但没有正确限制其他启动/调试路径，完整物理安全不能仅由这一条链保证。

### 2.3 各阶段资产与信任边界

| 阶段 | 可信输入 | 非信任输入 | 产出 |
|---|---|---|---|
| 复位与模式选择 | 硬件复位、不可变 ROM、有效 eFuse 配置 | 外部引脚及 Flash 中的内容 | 进入允许的启动模式 |
| ROM | eFuse 中未撤销的根摘要、不可变验证策略 | 待验证 Bootloader、Signature Block | 验证成功的二级 Bootloader；否则终止该路径 |
| 二级 Bootloader | 已通过 ROM 验证的代码及其启动策略 | Partition Table、OTA Data、候选 App | 选择符合签名、状态、版本条件的 App |
| App 与升级服务 | 已认证的当前 App 及授权策略 | 网络固件、版本、配置请求 | 经过检验的候选更新，不替代下一次启动验签 |

关键点：ROM 认证的是二级 Bootloader 的内容，不会自动保证被签名 Bootloader 内包含正确的 App 验证策略。外部启用官方流程要求按 Secure Boot 配置构建 Bootloader，不能仅将任意 Bootloader 签名后就宣称 App 信任链完整。[R9]


# Part II — Hardware Architecture | 硬件架构

<a id="12-hardware"></a>
## 03. 硬件模块清单及架构需求

### 3.1 文档是否单独给出 Secure Boot RTL 规格？

没有找到公开的完整 Secure Boot v2 RTL 设计规格或必要硬件 IP 清单。ESP32-C3 Datasheet 的 Figure 4-2 确实在组件与电源域图中单独标出 Secure Boot 功能，与 SHA、RSA 等并列；这并不能证明存在一个独立的完整 RSA-PSS 验签引擎，也不能据框图确定内部控制逻辑或总线接口。TRM 提供相应子模块寄存器及功能描述。[R2]、[R10]

### 3.2 核心硬件模块清单（官方模块 + 设计提炼）

| 硬件/功能 | 需要的能力 | 对自研 MCU 的分类 | ESP32-C3 文档依据 |
|---|---|---|---|
| CPU | 执行初始可信代码、控制验证和跳转 | 基础必需 | TRM Ch.1 |
| Mask ROM / 可信不可变启动存储 | 保存不可变的初始启动代码 | 核心 | TRM Ch.3 / R1 |
| OTP/eFuse Controller | 保存可信摘要、用途、撤销、使能；读写保护 | 核心 | TRM Ch.4 |
| SHA-256 功能 | 镜像散列、公钥数据散列、PSS 相关运算 | 算法必需；独立加速器可选 | TRM Ch.21 |
| RSA-3072 功能 | 大数模幂、模乘等；完成 RSA-PSS 验签 | 算法必需；独立加速器可选 | TRM Ch.20 / R1 |
| Secure Boot 控制逻辑 | 启动安全策略、可信阶段协同 | 功能需求；是否独立 IP 需定义 | Datasheet Fig.4-2，内部未公开 |
| SRAM | 加载镜像、堆栈、验证工作区 | 基础必需（容量按实现） | TRM Ch.3 |
| SPI Flash Controller | 读取镜像及签名块 | C3 外部 Flash 启动必需 | TRM SPI 章节 |
| Cache/MMU | 映射 XIP 区域，匹配 Secure Padding | C3 XIP 设计所需 | TRM Ch.3 / R1 |
| Boot Mode / Reset | 选择及限制启动入口、复位序列 | 基础与安全配套 | TRM Ch.7 |
| Debug Control | 限制 JTAG / Download 权限 | 量产安全配套 | R1/R6/R7 |
| eFuse 冗余及纠错 | 读取可靠性、异常记录 | 建议的硬件可靠性需求 | TRM Ch.4 / R4 |

注意：RSA Accelerator 是多精度算术加速 IP，不一定包含完整 PSS 协议逻辑。C3 SHA 模块支持 SHA-1/224/256 与 CPU、DMA 输入路径，但 RSA Secure Boot 只要求相应 SHA-256 能力，DMA 不是功能上的必要条件。公钥及 R/M' 的编码需兼容签名格式。[R2]

### 3.3 可选/配套模块清单

| 模块 | 对 RSA Secure Boot 基础验签是否必需 | 用途 |
|---|---|---|
| AES / XTS-AES | 否 | Flash 机密性 |
| HMAC | 否 | 数据认证、调试授权、密钥派生等 |
| RSA Digital Signature Peripheral (RSA_DS) | 否 | 使用设备受保护的私钥生成签名，不是启动公钥验证的必要 IP |
| RNG/TRNG | 基础验签不需；设备秘密生成可能需要 | 安全密钥、随机数 |
| ECC accelerator | RSA 路径不需要 | 椭圆曲线算法 |
| PMP/Smepmp、PMS、World Controller | 非签名算法必需 | 运行时及执行权限隔离 |
| Bus Firewall / DMA Access Control | 取决于 SoC 的 Master 和威胁模型 | 约束非 CPU 请求 |
| Power/Clock Glitch Detector | 非算法必需 | 物理安全加固 |
| Watchdog、Brownout、Reset | 系统及安全策略相关 | 异常响应、可靠性 |

### 3.4 自研 MCU 逻辑架构（非官方 RTL）

```text
  ┌──────────────────────────────────── MCU ──────────────────────────────────┐
  │ 可信 Boot ROM ◄── CPU / Boot & Reset Control ──► SRAM / Cache / MMU      │
  │                         │                                                 │
  │                System Bus / Interconnect                                  │
  │    ┌───────────────┼────────────────┬──────────────────┐                  │
  │ OTP/eFuse       SHA-256          RSA/Bignum       SPI Flash Controller   │
  │ 根摘要及策略    镜像散列         公钥运算                   │              │
  │    │                                                        │              │
  │ Debug/Download Control        可选 XTS-AES、总线权限控制      │              │
  └─────────────────────────────────────────────────────────────┼──────────────┘
                                                        外部 Flash
                                                    Image + Signature Sector
```

硬件/软件分工建议：不必将整个 Secure Boot 流程做成一个新硬件 IP。可信 ROM 负责解析格式、选取摘要、安排运算、处理结果及安全跳转；OTP 提供不可逆信任状态；密码运算可以由 CPU 软件或加速器执行；硬件限制关键入口、权限或复位状态。最终要在威胁模型、启动延迟、面积、可维护性和测试覆盖之间权衡。

### 3.5 转为 Architecture Specification 的建议需求

| ID | 设计需求建议 | 验收原则 |
|---|---|---|
| HW-01 | 可信初始启动存储及复位入口 | 不能被未授权 Flash 更新改变 |
| HW-02 | 根摘要、撤销及安全状态的不可逆配置 | 已保护字段不能被未授权修改；撤销不能恢复 |
| HW-03 | 根摘要可读、秘密密钥读保护 | 按 Key Purpose 验证正确权限 |
| HW-04 | SHA-256 及 RSA-3072 验证能力 | 已知答案及负面向量验证 |
| HW-05 | 禁止未授权启动、调试及下载路径 | 安全使能后按策略拒绝 |
| HW-06 | Flash 控制器及 XIP 映射边界 | 启动执行区域与已验证镜像匹配 |
| HW-07 | 掉电及异常状态安全响应 | 无不可信镜像获执行，故障按产品策略处理 |
| FW-01 | 严格解析镜像和签名块 | 异常长度、偏移、编码不得使安全策略失效 |
| FW-02 | 完整密钥信任与签名验证链 | 不信任未知或撤销密钥，不只依赖 CRC |
| FW-03 | 安全升级、版本和轮换管理 | 更新与撤销必须保留预定恢复策略 |
| PR-01 | 可重复、可审计的量产 Provisioning | 生产记录、保护位与读回验证一致 |

这些是可进一步分解的架构需求，不是 ESP32-C3 专有 RTL 必须照搬的列表，也不是自动满足任何安全认证的保证。

### 3.6 硬件与 ROM 的职责合同（自研 MCU 设计基线）

下述内容是规格级候选接口，不是 C3 真实 RTL、MMIO 地址或 ROM API；有些功能可由同一 IP 实现。每个模块都需要明确定义复位值、时序、权限和错误码，禁止将“完成信号”等同于“密码学验证通过”。

| 模块/接口 | 输入 / 操作 | 输出 / 状态 | 必须定义的异常与约束 |
|---|---|---|---|
| RST/BOOT（HW-01、HW-05、HW-07） | Reset cause、boot straps、OTP 安全状态 | 安全启动入口、允许模式、复位状态 | 安全使能后不允许非授权路径；OTP 状态异常如何进入安全失败；复位不得降低持久安全策略 |
| OTP（HW-02、HW-03） | Key Purpose/Slot 查询、授权烧写、保护设置 | 摘要、撤销/使能状态、读取/烧写错误 | 数据及用途一致；秘密不通过普通软件路径泄露；读保护返回值、保护组、错误记录、烧写电源门限、时序与授权需定义 |
| SHA（HW-04） | Mode、数据输入、start/update/final、复位清理 | 32-byte Hash、busy/done/error | 分段消息与整块一致；末尾 padding 的软件/硬件职责唯一；DMA 可选、计算超时拒绝验证 |
| RSA（HW-04） | N/E/S、Montgomery 参数，modexp request | 大数结果、done/error | 支持 3072-bit 路径；操作数序列化/字节序与 PSS 约定；无效输入不得产生错误成功判定；硬件算术不承担整个信任判断 |
| Flash / MMU（HW-06） | 已检查的物理地址范围、读取/映射请求 | 数据、错误、可执行映射 | 访问及算术溢出检查；镜像/签名范围不能越界；XIP 授权与签名覆盖一致 |
| SRAM / CPU（HW-01、FW-01） | 可信代码、装载段、栈和运算工作区 | 加载后的镜像、验证状态 | 隔离待验证数据和可信工作区；范围、入口、重叠、DMA 访问限制；异常跳转不得执行未认证代码 |
| Debug/Download（HW-05） | OTP 策略、接口选择、可选认证结果 | 允许或拒绝调试/下载 | 区分永久/软禁用；认证状态随复位清除；拒绝未授权 RAM 执行及寄存器访问 |
| Bus / 执行保护（可选加固） | Master/World/Privilege、地址、权限规则 | Allow/Deny/Fault | 约束真正存在的 Master；敏感控制寄存器锁定；权限交接与异常恢复；PMP 不能独立管 DMA |
| XTS-AES（可选配套） | 受保护 Key、物理地址、明/密文 | XTS 输出、状态 | 正确 Tweak/地址语义，普通软件不得读取受保护 Key；不得宣称具备每块认证 |

### 3.7 设计参数与待测性能

| 建议规格项 | C3 有依据的基准或自研待填项 | 如何验证 |
|---|---|---|
| Secure Boot 密码配置 | RSA-3072/PSS、SHA-256、salt=32 bytes（C3，R1） | RFC 向量与签名工具 golden/reference 向量 |
| 根摘要数量/容量 | 最多三根，逻辑摘要 96 bytes；OTP 额外字段/编码另计 | OTP 布局审查及所有槽的正反向测试 |
| Boot image 最大尺寸 | C3 默认布局 0x8000 空间；ROM 文档另有 64 KiB binary ceiling（不含 4 KiB signature） | 链接脚本、镜像工具、大小/对齐边界测试（R20） |
| ROM 容量、栈、SRAM scratch | 未核实 C3 实际 ROM 验签代码占用；自研按链接 Map 和最坏调用栈确定 | 静态 map、最大镜像、峰值栈与运行内存测试 |
| Hash/模幂吞吐与超时 | 自研 TBD；不得把算法能力直接当作速度证明 | 常温/温度/电压范围、最大镜像、最坏 Flash 读速和冷启动测量 |
| 启动时间与复位 watchdog | 自研预算；覆盖最高签名候选数、I/O、错误响应 | 各路径分阶段计时，与 watchdog 配置验收 |
| 总线访问权限、故障记录 | 自研 TBD；根据 CPU、DMA、外设实际拓扑 | 每个 Master/Mode 与目标资源的允许/拒绝矩阵 |
| 功耗、面积、时钟域、OTP 编程条件 | 自研 TBD，需宏/IP、工艺及产品指标 | RTL/CDC、综合、实物电气与可靠性测试 |

启动时间可按 `T_boot = T_reset + T_efuse + T_flash_load + T_hash + ΣT_signature_candidate + T_policy + T_handoff` 估算，需避免重复计入硬件流水重叠；正式指标以测量为准。这只是预算分解，不是 C3 测得数据。

<a id="04-efuse"></a>
## 04. eFuse 布局与访问权限

### 4.1 Key Block 与 Key Purpose

ESP32-C3 提供六个通用 256-bit Key Block：`BLOCK_KEY0..5`，对应物理 eFuse `BLOCK4..9`。每个块的用途由 `KEY_PURPOSE_0..5` 指定。逻辑 Digest 编号不是物理块号，不必固定绑定。[R1]、[R2]、[R4]

| eFuse 字段 | 容量/含义 |
|---|---|
| BLOCK_KEYn | 256-bit 密钥/摘要数据 |
| KEY_PURPOSE_n | 4-bit 用途编号 |
| SECURE_BOOT_DIGEST0/1/2 | 逻辑根公钥摘要用途（9/10/11） |
| SECURE_BOOT_EN | 安全启动使能 |
| SECURE_BOOT_KEY_REVOKE0/1/2 | 禁用相应逻辑摘要 |
| SECURE_BOOT_AGGRESSIVE_REVOKE | ROM 激进撤销模式 |
| SECURE_VERSION | 16-bit App 防降级字段 |
| RD_DIS / WR_DIS | 读保护与写保护控制 |

一种示例分配（并非 C3 固定映射）：

| 物理 Key Block | 用途 | 权限 |
|---|---|---|
| KEY0 | SECURE_BOOT_DIGEST0 | 可读、写保护 |
| KEY1 | SECURE_BOOT_DIGEST1 | 可读、写保护 |
| KEY2 | SECURE_BOOT_DIGEST2 | 可读、写保护 |
| KEY3 | XTS_AES_128_KEY | 读写保护 |
| KEY4 | HMAC_DOWN_JTAG（可选） | 读写保护 |
| KEY5 | 尚未分配 | 依产品策略处理 |

### 4.2 为什么 Secure Boot 摘要不能设置读保护？

| 数据 | 是否保密 | 软件读权限 |
|---|---|---|
| Secure Boot 公钥摘要 | 否 | 必须保持可读 |
| Flash Encryption 对称密钥 | 是 | 应读保护 |
| HMAC 密钥 | 是 | 应读保护 |

根摘要要被 ROM/Bootloader 读取进行比较；把它读保护可能使软件读取结果不再是正确摘要。乐鑫默认在启用 Secure Boot 时锁定进一步修改 `RD_DIS` 的能力（`WR_DIS_RD_DIS`），以降低异常状态及故障注入风险。需要读保护的秘密密钥，最好在此之前完成烧写及读保护。不要将 eFuse 数据块写保护与 `KEY_PURPOSE` 字段保护混为一谈。[R1]、[R4]

### 4.3 编码及不可逆性

- BLOCK0 对相关字段采用硬件四份冗余；不能据此推断具体投票算法或其对所有故障的抵抗能力。
- BLOCK1～BLOCK10 使用 Reed-Solomon RS(44,32)：32 bytes 数据和 12 bytes 校验符号，当前官方 eFuse 文档描述最多可纠正 6 个错误字节。
- RS 块应按官方工具及编码约束整体规划、烧写；不能把它当作可反复增改的普通 Flash 存储。
- eFuse 烧写不可逆；不要在没有确认芯片型号、保护位关联关系及恢复方案时执行实物烧写。[R2]、[R4]

### 4.4 关键 eFuse 位地址及写保护关联（C3，v6.1.1）

下表来自 [R4] 的 eFuse 字段表及 [R2] Ch.4 Table 4.3-1。Bit 是 BLOCK0 的逻辑位偏移，不是 MMIO register offset 或芯片内部物理熔丝地址。读写保护是另外的控制字段。

| 字段 | BLOCK0 起始 bit | 位宽 | 保护该字段的 WR_DIS bit |
|---|---:|---:|---:|
| RD_DIS | 32 | 7 | 0 |
| SPI_BOOT_CRYPT_CNT | 82 | 3 | 4 |
| SECURE_BOOT_KEY_REVOKE0/1/2 | 85/86/87 | 各 1 | 5/6/7 |
| KEY_PURPOSE_0..5 | 88+4n (n=0..5) | 各 4 | 8+n |
| SECURE_BOOT_EN | 116 | 1 | 15 |
| SECURE_BOOT_AGGRESSIVE_REVOKE | 117 | 1 | 16 |
| DIS_DOWNLOAD_MODE | 128 | 1 | 18 |
| DIS_DIRECT_BOOT | 129 | 1 | 18 |
| DIS_USB_SERIAL_JTAG_DOWNLOAD_MODE | 132 | 1 | 18 |
| ENABLE_SECURITY_DOWNLOAD | 133 | 1 | 18 |
| SECURE_VERSION | 142 | 16 | 18 |

此表仅列关键字段，完整定义及修订差异需查对应字段 CSV/TRM。`WR_DIS` bit 18 保护多个字段，其中包括 `SECURE_VERSION`：如果设计仍需要后续 Anti-Rollback 递增，不能在不审查共有保护位的情况下提前锁死该组。类似地，不能随意写保护未来仍需撤销的 Key Revoke bits。不要按照表中字段孤立执行烧写。

### 4.5 OTP 容量与字段设计方法（自研建议）

最低根摘要数据区容量为 `256 × 支持的根数量`，三个根占用 768 bit（96 bytes）逻辑数据；另外为用途、撤销、使能、保护、版本等保留空间，冗余和 ECC 按物理实现另算。须在寄存器/OTP 规格中定义：读写访问主体、读保护返回行为、写保护生效点、烧写前后读回、错误检测/中断或复位、掉电处理、保护组依赖、未配置 Key 的判定、保留位策略。支持的烧写次数、冗余物理面积及电气参数待器件/OTP macro 规格确认。


### 4.6 eFuse Controller 的数据路径（D/P）

TRM 正文 §4.3.3 描述芯片系统复位时自动加载 eFuse 到读寄存器，也允许显式触发读取；读寄存器保持结果直到下一次加载。因而“物理熔丝状态”和“软件当前可见的读取快照”必须区分。eFuse 的永久状态、读寄存器读保护、烧写请求、硬件用途路由是不同层面的机制。

```text
OTP array --> redundant/RS decode --> read registers --> public configuration/digest to CPU
    ^                                      |                    (subject to protection)
    |                                      +--> purpose/policy consumers (logical view)
program data/check words --> command & timing control --> OTP programming operation
                                   |--> status and error reporting
```

这张图只表达公开接口及逻辑职责，未核实内部 mux、硬件秘密 Key 总线拓扑或瞬态时序。官方文档说明受读保护的秘密可供对应硬件使用，不能据此推断每个消费者的实际信号连接。

### 4.7 公开寄存器证据（TRM v1.4 Ch.4 §4.3.3、register summary）

以下地址均为相对 eFuse Controller 的 register offset，不是 §4.4 的 OTP 逻辑 bit offset。仅用于体系结构分析，不是实物烧写脚本。

| 公开寄存器 | Offset | 功能 |
|---|---:|---|
| EFUSE_PGM_DATA0..7_REG | 0x0000..0x001C | 待编程数据工作区 |
| EFUSE_PGM_CHECK_VALUE0..2_REG | 0x0020..0x0028 | RS 校验符号工作区 |
| EFUSE_RD_WR_DIS_REG | 0x002C | BLOCK0 写保护读回 |
| EFUSE_RD_REPEAT_DATA0..4_REG | 0x0030..0x0040 | BLOCK0 其余配置字段的读取快照 |
| EFUSE_CONF_REG | 0x01CC | 操作模式配置 |
| EFUSE_STATUS_REG | 0x01D0 | 控制器状态 |
| EFUSE_CMD_REG | 0x01D4 | read/program 请求及块选择 |
| EFUSE_INT_RAW_REG / INT_ST_REG | 0x01D8 / 0x01DC | 事件/状态 |
| EFUSE_DAC_CONF_REG | 0x01E8 | OTP 编程电压配置 |
| EFUSE_RD_TIM_CONF_REG | 0x01EC | 读时序 |
| EFUSE_WR_TIM_CONF1/2_REG | 0x01F0 / 0x01F4 | 编程时序 |
| EFUSE_RD_REPEAT_ERR0..3_REG | 见 TRM | BLOCK0 冗余不一致报告（WR_DIS 除外） |
| EFUSE_RD_RS_ERR0..1_REG | 见 TRM | BLOCK1..10 RS decode 及纠正字节数 |

控制流程（D）：系统 reset 或显式读取请求 → controller 更新读寄存器 → read-complete → 软件读取结果与错误状态。编程完成事件与配置真正可用并非同一概念；生产流程须按官方库完成重新读取及语义核验后才提交设备状态。禁止直接依据本表在生产芯片烧写；具体编程条件、时钟、VDDQ 和保护依赖以 TRM/官方工具及板级条件为准。

### 4.8 OTP 控制器候选设计验收（P，不是 C3 内部 FSM）

| 状态/接口 | 语义及约束 | 失败处理 |
|---|---|---|
| RESET/LOAD | 持久配置加载、纠错及 shadow valid；禁止在未确认策略前交接 | 等待/拒绝受保护启动 |
| IDLE/READ | 定义公开摘要、秘密 Key、普通寄存器读回及硬件消费者权限 | 读保护不得被绕过 |
| PROGRAM_REQUEST | 授权检查、用途/目标块/锁定及编程条件检查 | 拒绝不合规操作 |
| PROGRAM/VERIFY | 明确 busy、错误、掉电与不可逆位状态 | 禁止未经核验即标记成功 |
| RELOAD | 同步实际配置与可见快照；定义锁定生效点 | 异常不可产生新的信任根 |
| ERROR | 分别处理 corrected/uncorrectable、冗余不一致及超时 | 自研定义安全失败及工厂隔离 |

P 级需求：明确 reset domain 和 power domain、密钥路由消费许可、软件/外设和 DMA 访问权限、策略更新的原子性、readback 一致性、错误传播及不可逆锁定。C3 ROM 是否检查每个 ECC 标志、内部多数表决、保护位实际生效周期并未核实；不得用本表替代 RTL 或芯片实测证据。

### 4.9 RD_DIS 例外与根配置约束（D/P）

R22 `CONFIG_SECURE_BOOT_V2_ALLOW_EFUSE_RD_DIS` 默认关闭；首次启用时 Bootloader 写保护 RD_DIS，防止再配置读保护。若开启例外，可在 SB 启用后继续保护 HMAC 等秘密，但也可能使根摘要被设置为不可读并造成拒绝服务或削弱物理安全保证。应优先在受控工厂流程配好所需秘密并核验保护，再按官方路径锁定。若产品确需例外，记录原因、可调用主体、接口限制与替代控制。软件锁定、OTP 写保护及用途授权三者不可互换。

# Part III — Boot ROM Architecture | 启动 ROM 与镜像

<a id="03-signature"></a>
## 05. RSA-PSS 和镜像签名格式

### 5.1 密码参数

| 参数 | ESP32-C3 Secure Boot v2 (RSA) |
|---|---|
| RSA modulus | 3072 bit |
| 镜像 Hash | SHA-256 |
| 签名填充 | RSASSA-PSS（不是 PKCS#1 v1.5） |
| Mask generation | MGF1（SHA-256） |
| PSS salt length | 32 bytes |
| Trailer | 0xBC |
| 公钥根摘要 | SHA-256 |

RSA 公钥核心运算可表达为 `EM = S^e mod N`，随后必须按 PSS 编码规则完成验证；不是仅做一次指数运算后直接与 SHA-256 比较。任何公钥、数据长度、编码及边界异常应按验证策略拒绝。[R1]、[R13]

### 5.2 Signature Block 字节布局

下表来自 ESP-IDF Secure Boot v2 的 RSA Signature Block 格式，采用十进制偏移。每个块总长度为 1216 bytes。

| Offset | Size (bytes) | 字段 | 说明 |
|---:|---:|---|---|
| 0 | 1 | Magic | 0xE7 |
| 1 | 1 | Version | 0x02 |
| 2 | 2 | Reserved | 应为零的保留填充 |
| 4 | 32 | Image digest | 已填充镜像的 SHA-256，不包含签名块 |
| 36 | 384 | N | RSA modulus |
| 420 | 4 | E | RSA public exponent |
| 424 | 384 | R | Montgomery 运算预计算参数 |
| 808 | 4 | M' | Montgomery 运算预计算参数 |
| 812 | 384 | Signature | RSA-PSS 签名 |
| 1196 | 4 | CRC32 | 前 1196 bytes 的 CRC |
| 1200 | 16 | Padding | 零填充至 1216 bytes |

重要：eFuse 中的公钥摘要是对签名块 `[36, 812)` 这 776 bytes（N、E、R、M' 的序列化字段）计算 SHA-256。它不是 PEM 文件的 Hash、不是仅对 modulus 计算的 Hash，也不是镜像 Hash。字节表示、偏移及长度必须与官方工具一致。[R1]

### 5.3 Secure Padding 和镜像布局

```text
[     Image + secure padding     ][ Signature sector 4 KiB ]
|<-- SHA-256 / RSA-PSS 覆盖范围 -->|  （不包含 Signature Sector）
                                Signature sector 内：
                       [ Block 0 ][ Block 1 ][ Block 2 ][ 未使用 0xFF ]
                         1216 B     1216 B     1216 B      448 B（满三块时）
```

- App 默认按 Flash MMU 64 KiB 页边界进行 secure padding，使映射页中的相关内容也在验证范围内。
- 签名覆盖镜像及 secure padding，但不覆盖后附的签名 sector 本身。
- 签名 sector 起始地址 4 KiB 对齐，最多容纳三个签名块（3 × 1216 = 3648 bytes）。
- Secure Padding 的 64 KiB 规则针对 App，不应不加区分地套到 Bootloader 的所有构建选项。[R1]

示例：580 KiB App + 60 KiB padding = 640 KiB 签名输入；再附加 4 KiB 签名 sector，总计 644 KiB。实际分区还需考虑 Flash layout、MMU 和 Bootloader 大小。

### 5.4 验证逻辑（概念伪代码）

```text
读取镜像及签名块
对各候选签名块执行：
    检查格式和 CRC
    计算签名块中指定公钥参数的 SHA-256
    与有效、未撤销的 eFuse 摘要匹配
    按镜像编码计算 SHA-256 并检查镜像摘要
    用可信公钥执行 RSA-PSS 验证
任何一个符合策略的签名通过 -> 镜像可进入后续启动检查
不存在符合策略的签名 -> 拒绝镜像
```

官方签名块有效性描述明确提及 Magic 及 CRC32。Version、Reserved 等字段按官方格式生成；不能在未审计源码之前断言 ROM 对每个字段分别施加了独立检查。此为功能表达，不是 ROM 源码、真实循环顺序或指令级执行路径。硬件 Secure Boot 支持一个有效签名即可建立相应的镜像信任，不要求三个私钥共同签名。[R1]

### 5.5 Secure Padding：三个不同的边界（D/M）

R22 `CONFIG_SECURE_BOOT_ALLOW_SHORT_APP_PARTITION` 明确描述默认规则：App 分区长度需为 64 KiB 倍数且执行 secure padding；Bootloader 还检查从签名区域末尾到下一个 64 KiB 边界之间的空间没有被写入。原因是 Flash Cache 以整个 MMU 页映射；签名有效不等价于所有被映射字节均受认证。此配置打开时放宽 App 分区大小对齐并取消相应 64 KiB 填充，应作为不安全例外单独评审。分区起始地址的对齐要求仍须查 R19，不可将长度对齐与起始对齐混同。

```text
App partition begin (64 KiB aligned)
  | actual image | secure padding | signature sector | remaining page tail |
  |<---- signed and hashed ------>|<--- 4 KiB ------>|<-- erase check ----->|
  |---------------------- applicable mapped page boundaries --------------|
```

设 A 为未填充镜像字节数，P=65536，S=4096，B=ceil(A/P)×P（默认 App 简化模型，实际工具可能有额外镜像格式约束），签名 sector 结束位置为 B+S；下一页边界为 ceil((B+S)/P)×P。对于 1 MiB 的默认对齐分区，能容纳的最大 64 KiB 对齐签名输入为 960 KiB，而不是 1 MiB。640 KiB 签名输入加上 4 KiB 签名后，还应考虑直到 704 KiB 页边界的剩余 60 KiB。不要把此尾部画进签名覆盖区，也不要认为签名 sector 的 448-byte 剩余与该页尾是同一对象。对 Bootloader 不直接应用 App MMU 填充公式。实际尺寸由构建工具和选定分区布局确认。

### 5.6 Montgomery 参数与 RSA 外设的职责（D/S/M）

为便于说明，令 n 为 3072-bit 模数（TRM 中称 M），b=2^32，w=96 个 32-bit word，B=b^w=2^3072。签名格式所称的 R（TRM 称 r，esptool 源码称 rinv）与 Montgomery radix B 不同：

- R_field = B² mod n = 2^6144 mod n，按 384 bytes 序列化。
- M_prime = −n⁻¹ mod 2^32，按 4 bytes 序列化，因此 (n × M_prime + 1) mod 2^32 = 0。
- 签名整数 s 必须属于 [0,n)，运算为 m=s^e mod n；规范将 m 转为定长 EMSA-PSS 编码 EM，再执行编码验证。

R24 的 `_get_sbv2_rsa_primitives` 支持上述公式；TRM 正文 §20.3.1 说明 r/M′ 由软件预计算，外设处理大数模幂。下表是公开通用 RSA 外设接口，不证明 C3 ROM 一定经由这些 MMIO 寄存器操作。

| 公开外设接口 | 模幂角色（RSA-3072） | 证据 |
|---|---|---|
| RSA_MODE_REG (0x0804) | 96 words 的长度编码 95 | TRM §20.3.1 / register summary |
| RSA_M_PRIME_REG (0x0800) | 32-bit M_prime | 同上 |
| RSA_X_MEM | 96 words 的签名整数 s | 同上 |
| RSA_Y_MEM | 指数 e，扩展到所选运算长度 | 同上 |
| RSA_M_MEM | modulus n，96 words | 同上 |
| RSA_Z_MEM | 初始 r；计算完成后读取结果 m | 同上 |
| RSA_MODEXP_START_REG (0x080C) | 启动模幂 | 同上 |
| RSA_IDLE_REG / RSA 中断 | 运算完成，不代表 PSS 验证成功 | 同上 |

TRM 指定大数 word 的低位放低地址，且运算可覆盖部分输入工作区。软件需按每次运算重新初始化被覆盖的区域，并确保 RSA_DS 与 RSA 外设不会冲突。自研接口必须另外定义超时、错误、长度、清理以及跨主机访问控制；不能把运算 idle 或中断作为 trusted image 的单一判定。

### 5.7 SHA 外设及 PSS 软件工作（D/M/P）

C3 TRM v1.4 正文 SHA §21.3 和 register summary 给出下列通用接口。Typical SHA 由 CPU 提供消息，DMA-SHA 由 DMA 提供；是否及何时由 ROM 使用哪一路尚未核实。

| 通用接口 | 相对偏移 | 职责 |
|---|---:|---|
| SHA_MODE_REG | 见 TRM register summary | SHA-256 模式值 2 |
| SHA_START_REG | 0x0010 | 首块计算 |
| SHA_CONTINUE_REG | 0x0014 | 后续块计算 |
| SHA_BUSY_REG | 0x0018 | 运算状态 |
| SHA_DMA_START_REG | 0x001C | DMA 模式启动 |
| SHA_H_0..7_REG | 0x0040..0x005C | SHA-256 的 8 个结果 word |
| SHA_M_0_REG 起 | 0x0080 | 消息工作区 |

SHA-256 的消息分块为 64 bytes；散列算法自己的末块填充（0x80、零、64-bit bit-length）与镜像 Secure Padding 完全不同。具体驱动应确认消息、状态字节序以及由谁生成算法填充，以免重复填充。所有输入摘要和结果比较均以标准字节序的 32-byte Hash 为准。[R14]

RFC 8017 §9.1.2 的 PSS 验证（数学层面，非 ROM 代码）：emBits=3071、emLen=384、hLen=32、sLen=32、DB 长 351，PS 长 318。EM 最后一字节应为 BC，最高不用位受限制；用 MGF1(H,351) 还原 DB，检查约定的零串、01 分隔及 32-byte Salt；重新计算 SHA-256(8-byte 零串 || messageHash || salt)，比较所得 H。这里 messageHash 是 padded image 的 SHA-256。MGF1 使用 32-bit 大端计数；在 351 bytes 的例子中生成 11 个 32-byte SHA-256 输出并截断。CRC、根摘要匹配、镜像 Hash 比对、PSS 编码验证及最终边界检查各自独立，不能互相代替。

### 5.8 签名块序列化与 CRC（S/M）

R24 的 `generate_rsa_signature_block` 指定 N/R/Signature 为 little-endian 的定宽整数序列，E/M_prime/CRC 为 32-bit little-endian。Image digest 为 SHA-256 原始字节串，不反转。PSS 签名通常由密码库以大端 384-byte 字节串给出，落盘前反转为小端，读取后恢复规范字节序；RSA 工作区也使用低位 word 放低地址。不可对整个 776-byte 根摘要输入再反转。CRC 使用与 `zlib.crc32` 一致的 CRC-32/ISO-HDLC：poly=0x04C11DB7（反射表示 EDB88320），反射输入/输出、初始与最终异或 FFFFFFFF，覆盖前 1196 bytes，小端存储。校验值 `CRC32(b"123456789")=0xCBF43926`，存储字节 `26 39 F4 CB`。这用于传输/格式快速检查，不是密码学保护。

| 对象 | 计算/表示 | 禁止混淆 |
|---|---|---|
| Root digest | SHA256(block[36:812]) | 不是 PEM / DER 公钥 Hash |
| Image digest | SHA256(padded image) | 不是签名 sector 的 Hash |
| PSS signature | 固定 384-byte LE 整数 | 不是直接对 Hash 裸模幂 |
| CRC | 1196 bytes → 4-byte LE | 不提供签名认证 |
| Padding | 签名块末尾 16 字节 0；sector 其余未用位置 FF | 不同于 App secure padding 与 SHA padding |

### 5.9 可复现的主机密码学自检

§14.4 给出独立实现的构造/验签测试，用临时生成的测试 RSA 私钥验证字节序、Hash、CRC、Montgomery 参数及正负向量。它不是 Espressif golden binary 或真实设备验证，也不声称验证了 ROM 的字段检查策略。

<a id="06-rom-flow"></a>
## 06. Boot ROM、镜像装载及安全状态机

### 6.1 Flash 布局与镜像装载边界（官方 + 解析）

C3 的 v6.1.1 文档定义的典型 Bootloader offset 为 0x0，Partition Table 默认 offset 为 0x8000（可调整，4 KiB 对齐）。在默认布局下 Bootloader 可用空间为 0x8000 bytes；Secure Boot v2 另有 ROM 固定验签缓冲区的绝对 binary 大小上限 64 KiB（0x10000，不含 4 KiB 签名区域）。实际 Bootloader 镜像和签名 sector 必须在可用分区内，不能因为增加了分区表偏移就忽略 ROM 容量限制。[R19]、[R20]

一个**自研说明用的 C3 OTA 两槽示例**（非官方默认 CSV，使用无 factory/test subtype 设计候选，实际容量按 Flash 和构建产物调整）：

| 区域 | Offset | Size | 校验 |
|---|---:|---:|---|
| Bootloader 及签名区 | 0x000000 | ≤0x8000（默认分区表偏移约束） | ROM RSA-PSS |
| Partition Table | 0x008000 | 0x1000 | 结构与 MD5，非密码学授权 |
| NVS | 0x009000 | 0x4000 | 按应用及 NVS 配置 |
| OTA Data | 0x00D000 | 0x2000 | OTA 状态与冗余写入设计 |
| PHY init | 0x00F000 | 0x1000 | 按产品配置 |
| OTA_0 App | 0x010000 | 0x100000 | Bootloader 签名及可选版本检查 |
| OTA_1 App | 0x110000 | 0x100000 | 同上 |

签名 sector 是镜像结束后的专用区域，不要把每个 App 分区的整个容量视为有效正文，也不要把镜像中的入口地址（CPU 地址）等同于 Flash offset。Secure Padding、签名空间和实际 Flash 大小需单独验证。以上示例只表示区域计算与非重叠关系，不承诺所有组件默认在该布局可用。[R19]、[R20]

App Image 由主/扩展镜像头、段头、段数据和尾部校验等组成：镜像头含入口地址信息，段头包含目标地址及长度，按配置可含 simple SHA-256。simple hash 和普通 checksum 用于数据错误检查，并不是公钥认证；启用 Secure Boot 时签名还覆盖相应正文（含 simple hash 和 secure padding）。[R21]、[R23]

### 6.2 官方 ROM 和二级 Bootloader 的分工

| 阶段 | 官方可确认行为 | 尚待确认的实现细节 |
|---|---|---|
| ROM 启动模式选择 | 读取安全使能状态，按 boot mode 执行允许的启动流程 | 各复位原因的完整判定、所有异常状态的内部指令路径 |
| ROM 装载和验证 | 装载二级 Bootloader、验证签名；未通过不执行；固定验签缓冲区有尺寸限制 | 内部读写顺序、缓冲区具体地址、全量内存占用、是否有冗余硬件状态机 |
| ROM 向 Bootloader 交接 | 在验证成功后执行二级 Bootloader | 交接前后的具体 PMP/PMS 配置、CSR/register 清单、异常上下文初始化 |
| Bootloader 向 App 交接 | 根据分区及 OTA 状态选择候选 App，验证后启动；可选 App 安全版本检查 | 固定 IDF tag 的全部调用函数、检查的准确先后关系、特殊恢复优先级 |

依据 [R1]、[R5]、[R9]、[R20]。不可把逻辑“先验签再允许执行”理解为验证之前从不读取或装载任何数据。C3 官方描述 ROM 会装载 Bootloader 进行验证。对自研实现，待验证数据的装载路径、可写区和可执行边界是独立的安全需求。

### 6.3 Boot ROM 概念安全状态机（自研设计参考）

```text
RESET -> READ_PERSISTENT_POLICY -> SELECT_ALLOWED_BOOT_MODE
              │                            │
              │ 安全策略异常                 ├──未使能：按受控普通/工厂启动策略
              │                            │
              │                            └──已使能：LOAD_AND_CHECK_IMAGE
              │                                          │
              ▼                                          ▼
              FAIL <──────────失效模式/异常结论────── VERIFY_TRUSTED_SIGNATURE
              │                                          │
              │ (允许的恢复/安全停止/复位)                  ├──无合法签名 → FAIL
              │                                          │
              │                                          ▼
              │                              CHECK_EXECUTION_PRECONDITIONS
              │                                          │
              └──────────────────────────────────────────┤ 不满足 → FAIL
                                                         ▼
                                      HANDOFF_TO_VERIFIED_BOOTLOADER
```

这是完整功能控制要求的概念表达，不是 C3 ROM 代码反编译。已启用 Secure Boot 时不存在由验证失败自动切换为普通未验证启动的正常策略边。若产品需要恢复，恢复镜像仍须由可信路径认证。是否复位、停止、进入 Secure Download 或尝试备用 Bootloader，必须按芯片能力和产品配置另定义，不能统一假设。

| 状态 | 输入及检查 | 成功门限 | 失败处理建议 |
|---|---|---|---|
| READ_PERSISTENT_POLICY | SB_EN、Key Purpose、摘要及撤销、模式相关位、读取错误 | 数据及配置符合设计策略 | OTP 异常不构成新增信任（按产品失败/恢复策略） |
| SELECT_ALLOWED_BOOT_MODE | boot straps、复位原因、安全模式 | 已使能时仅选择允许路径 | 拒绝非授权模式 |
| LOAD_AND_CHECK_IMAGE | Flash 范围、命令结果、头、段长度/地址、签名区位置 | 所有将要读取/写入的范围处于定义内 | 拒绝镜像或安全失败 |
| VERIFY_TRUSTED_SIGNATURE | 完整镜像、签名块、可信根及 PSS 参数 | 至少一个签名符合信任及签名验证约束 | 无可用签名即拒绝；可按已定义的激进撤销条件处理 |
| CHECK_EXECUTION_PRECONDITIONS | 入口、装载结果、执行映射、必要版本策略等 | 所有需要的边界与权限条件满足 | 拒绝交接，不开放未授权执行 |
| HANDOFF | 已认证镜像标识、合法入口、配置/异常状态 | 按交接合同设置环境并转移控制 | 不对异常状态继续执行 |

**安全设计约束**：受控装载和认证应维持“验证对象=最终执行对象”的对应关系，包括长度、入口、段目标、有效映射、映射别名、总线上其他具有写能力的 Master 及 Flash 控制器状态。镜像边界解析、整体验签、XIP 运行期完整性是不同问题；后者不能由 XTS-AES 自动保证。

### 6.4 ROM/Bootloader 交接合同待规格化

| 交接项目 | 自研候选约束 | C3 公开实现证据 |
|---|---|---|
| 执行入口、加载段 | 入口符合已签名镜像；不得覆盖 ROM 信任代码/工作区 | 公开镜像格式描述，内部完整检查路径待源码/芯片资料 |
| 处理器初态 | 栈、异常向量、特权状态、必要的时钟/Cache/MMU 状态定义清楚 | 逐阶段 CSR/寄存器值未确认 |
| OTP 安全状态 | 交接后不允许未授权修改根集合，撤销及计数符合生命周期策略 | 关键 eFuse 和使能已公开，具体全部交接时点未确认 |
| 已验证信息 | 验证状态与实际装载范围一致，必要时保存受保护的交接信息 | 不宣称 C3 存在指定格式的 verified manifest / handoff token |
| DMA/调试/取指权限 | 禁止未授权 Master 修改即将执行的镜像；跨阶段开放权限前确认所需边界 | C3 PMS、JTAG、Flash 权限分别有文档，但 ROM 时序未完整确认 |
| 工作区处理与错误 | 不泄露必要秘密，耗时操作有超时；拒绝未认证执行 | C3 ROM 内部清理、返回码和所有失败处理待确认 |

以上应成为后续 Boot ROM Software Specification 和硬件接口文档的输入，不应直接写成 C3 ROM 正在执行的确切函数调用。


### 6.5 Boot ROM 候选软件规格：阶段与可观测结果（P）

下表描述自研 RISC-V MCU 的软件架构，不是 ESP32-C3 ROM 反汇编。公开事实仅限：R1 的 ROM 装载/验证 Bootloader、第二阶段验证 App；R2 的 reset、boot mode、Flash、OTP 与通用密码外设机制。初始化时钟、栈、Cache 或具体 CSR 的 C3 顺序仍待确认。

| Stage | 输入 | 候选操作与要求 | 可观测检查点 |
|---|---|---|---|
| ROM-00 reset | 芯片复位、strap | 从不可变入口启动；建立受控 stack 与异常向量；未完成策略前不执行可变代码 | PC 和可信栈范围 |
| ROM-01 platform | OTP readiness、Clock/Reset | 初始化可信 SRAM scratch、必要时钟、Flash 读取路径；禁用未授权 Master/调试 | ready/error、权限及配置回读 |
| ROM-02 policy | 永久使能/撤销/用途/摘要及接口策略 | 将持久安全策略转为只供可信代码使用的快照；异常不扩大许可 | 允许的启动模式、有效信任集合 |
| ROM-03 parse | 镜像头、Flash 范围 | 检查 magic/芯片兼容性/长度及段数、地址溢出；计算可读区与签名 sector 边界 | 所有读取均有边界证明 |
| ROM-04 load | 已受控输入、镜像段 | 只装载到允许区域；可信 ROM scratch/stack/向量不可被待验证数据覆盖 | 加载区间表与拒绝日志 |
| ROM-05 authenticate | 镜像/签名/信任集合 | 检查指定输入；使用 SHA/RSA/PSS 验证；至少一个合规签名且所有必需条件满足 | 认证对象、候选根、成功/失败状态 |
| ROM-06 commit | 验证结果与实际装载映射 | 进一步核验入口、区间及权限；冻结可变映射或按策略防止篡改；受控启用取指 | 执行许可与已验证对象一致 |
| ROM-07 handoff | PC、可信启动策略、错误状态 | 定义栈、CSR、Cache/MMU、PMP/总线保护与后续阶段职责；转移控制 | 合法第一条指令与交接状态 |
| ROM-ERR | 任一失败 | 不开放未认证执行；仅进入预定义的合法恢复/停止/复位路径 | 失败类别、受控恢复行为 |

### 6.6 Checked range、验证对象与装载对象绑定（P）

候选 ROM 的所有地址计算都采用 checked addition，并在产生读写之前验证：`length <= end - start`（先检查 start 位于范围内且 end>=start），之后才计算物理 Flash 或 CPU 目标区间。将允许装载区间与 Boot ROM stack、异常向量、验证 scratch、可写控制寄存器及其他段的边界比较；具体是否允许段重叠、零长度或 XIP 段由镜像 ABI 决定。不得仅依靠签名来接受已经越界的头字段：解析发生在认证前。

签名验证结果必须绑定镜像起点、签名覆盖长度、实际段目标及执行入口。若验证对象是 Flash 中的数据而执行对象在 SRAM 或重新映射的 XIP，需要控制复制、别名、DMA 和外部 Flash 修改的威胁；如果允许在认证前复制，复制对象不得取得执行许可。可选方案有受控 SRAM 装载后认证相同字节，或限制映射变化并独立评估外部 Flash 运行时完整性；不同方案的约束不同。无需假设 C3 有某个固定 handoff token 或使用某个 Smepmp 策略。

候选逻辑接口：`parse_image(range)->checked_metadata/error`、`hash_image(checked_range)->digest/error`、`verify_root(signature, policy)->trusted_key/error`、`verify_pss(key,digest,signature)->valid/error`、`commit_execution(authenticated_metadata)->handoff/error`。这些是规格接口，而非 IDF ROM 函数名。要求硬件运算超时、地址检查、OTP 异常及 cryptographic invalid 具有独立失败类型；异常处理不得跳过认证。正式交接须定义每个寄存器、权限、复位域与错误行为，再配合 RTL/ROM 验证。

### 6.7 公开 IDF 源码的有限核对（S，master 分支）

本次未成功取得 v6.1.1 固定 tag 对应源文件；以下仅是公开 master 分支已经观察到的锚点，不能当作 v6.1.1 精确调用图或 C3 ROM 代码：

| 公开文件 | 观察到的符号/行为 | 证据范围 |
|---|---|---|
| `components/bootloader_support/src/bootloader_utility.c` | Secure Boot v2 条件下调用 `esp_secure_boot_v2_permanently_enable(image_data)` 并检查返回结果 | R26；二级 Bootloader 软件，有多 SoC 配置分支 |
| `components/app_update/esp_ota_ops.c` | `ota_verify_partition` 对 App/Bootloader 调用 `esp_image_verify`；对 Partition Table 做结构验证；特定 data subtype 的签名验证调用 `esp_secure_boot_verify_sbv2_signature_block` | R27；OTA 软件侧，不能直接推出 ROM 路径 |
| `espsecure/__init__.py` | `_get_sbv2_rsa_primitives`、`generate_rsa_signature_block` 及签名块 CRC/PSS 代码 | R24；主机签发格式，不是 Boot ROM 实现 |

后续固定版本审计：记录 commit SHA、依赖工具版本及实际 `sdkconfig`；从二级 Bootloader 入口追踪镜像校验、首次使能、eFuse 批处理和 App 装载；从 `esp_ota_end` 与撤销 API 追踪数据验证、状态保存、回退与不可逆操作；ROM 仅在获得对应芯片 revision 的可信证据时补充调用/寄存器时序。不得将 master 和 v6.1.1 的配置或行为直接合并作为官方事实。

# Part IV — Device Lifecycle & Key Management | 生命周期及密钥

<a id="06-provisioning"></a>
## 07. 首次上电与安全初始化

官方提供两类方式：[R1]、[R9]

- **首次启动由二级 Bootloader 完成**：先烧录配置了相关安全选项的固件；Bootloader 在首次启动期间完成密钥摘要和安全 eFuse 配置，在有效 App/分区表等前置条件满足后启用 Secure Boot。
- **外部量产工具预置**：通过官方 eFuse 工具/工厂流程预烧摘要、密钥及保护配置，并烧录匹配的已签名镜像。

```text
设备仍未建立强制硬件信任链
    ↓ 在受控工厂环境写入可信镜像与配置
配置各 Key Purpose / 根公钥摘要 / 需要保密的密钥
    ↓ 确认有效性和访问保护
保护根摘要及关键配置；完成必要的秘密密钥读保护
    ↓ 检查启动镜像、恢复路径及量产策略
使能 Secure Boot / Flash Encryption（若需要）及接口限制
    ↓ 重启并验证配置一致性
设备进入安全启动状态
```

这是依赖关系示意，不代表所有 ESP-IDF 版本精确的函数调用或烧写顺序。官方指出 Secure Boot 的首次启用过程可在复位后再次启动，但 Flash 就地加密过程若断电可能损坏内容，需要按官方恢复流程处理。不能把两者的断电行为视为相同。[R1]、[R3]

**建议**：把工厂签名、镜像真实性检查、eFuse 读回验证、掉电测试、锁定位的依赖关系和失败隔离形成独立的量产状态机。对于已启用 Secure Boot 的后续更新，必须确保新的镜像仍由有效信任根签名。

### 7.1 两种官方流程的关键差别

| | Bootloader 首次启动方式 | 外部主机方式 |
|---|---|---|
| 烧写主体 | 工厂预烧的受控二级 Bootloader | 受控工厂主机及官方工具 |
| 初始信任 | 安全功能使能前的可信产线、镜像和物理控制 | 受控工厂环境、准确的密钥及设备绑定 |
| 使能和写保护 | 由对应安全配置及 Bootloader 执行 | 外部工具按官方工作流配置 |
| 镜像放入时机 | 官方要求已有有效分区表及 App 才进行首次启用 | 官方外部工作流存在先使能、再完成后续配置与烧录的阶段，不能假定任何中间状态都可启动 |
| Flash Encryption 配合 | Bootloader 确保需保密的密钥完成读保护 | 官方要求先配置 FE，再配置 Secure Boot，避免 RD_DIS 先被锁定 |
| 掉电策略 | SB 首次初始化与 FE 就地加密需区别处理 | 工作流拆分阶段，有助于检查和恢复，但不能保证每个中间态掉电都安全可恢复 |

[R1]、[R3]、[R9]。外部工作流明确指出中途断电可能导致永久启动故障。量产环境不得在尚未完成配置的设备上假定 ROM 已能认证初始工厂镜像，也不得把工厂主机中的明文加密密钥和签名私钥混同存储。

### 7.2 Provisioning 安全状态机（建议，非 ESP-IDF 真实顺序）

```text
P0 设备识别/尚未完成量产
  -> P1 已授权的镜像、密钥和分区计划
  -> P2 根摘要、用途和秘密密钥已按所选流程配置
  -> P3 安全开关、保护组、接口限制的完整配置已经核对
  -> P4 已验证的安全启动与镜像状态
  -> P5 量产交付（进入运行生命周期）
任意异常 -> Q 隔离待处理；依据真实 eFuse 与镜像状态恢复或报废
```

P2→P3 表示工程验收的阶段归类，**不是声称所有烧写必须发生在某个固定门限之后**。官方外部主机流程会在其他安全 eFuse 之前设置 SECURE_BOOT_EN；自研设计可以另定义原子提交或受控恢复状态，并必须覆盖所有不可逆中间态。

| Gate | 所需证据 | 不满足时处理 |
|---|---|---|
| P0→P1 | 芯片型号/修订、eFuse 当前值、设备唯一标识、产线授权；构建/签名清单 | 不进行不可逆写入 |
| P1→P2 | 根 Digest 来自正确签名参数，逻辑槽连续且用途不重复；备用签名符合策略；FE/HMAC 密钥计划正确 | 拒绝烧写或隔离 |
| P2→P3 | 摘要与 Key Purpose 可验证读回；需保密的密钥受保护、根摘要可读；空槽及保护位依赖检查；镜像布局正确 | 停止后续写入，区分仍可修复与不可修复状态 |
| P3→P4 | ROM 正常验证 Bootloader，Bootloader 确实启用 App 验证；加密/下载/调试配置符合策略；所有必要镜像可用 | 隔离设备，不允许将失败设备标记为完成 |
| P4→P5 | 冷启动、合法/非法镜像验收、升级与恢复策略检查；记录芯片修订、固件版本、摘要指纹和 eFuse 状态（不记录秘密密钥明文） | 按量产不合格流程处理 |

### 7.3 断电、熔丝保护及恢复矩阵

| 中断位置 | 主要风险 | 工程校验 / 预期策略 |
|---|---|---|
| 写入根摘要或用途时 | 半配置、编码异常或不一致 | 读取实际字段/错误状态；依据编码约束判断能否恢复，不复写未知状态 |
| 设置保护位时 | 提前锁死后续必要权限 | 校验保护组依赖；确认无法补齐时隔离 |
| 启用安全启动、尚无匹配镜像 | 拒绝启动 | 只有产品预留授权恢复路径时才可恢复；禁止回退安全开关 |
| FE 就地转换过程中 | Flash 处于混合或损坏状态 | 依官方配置及实际加密状态恢复，保留主机预加密等合法路径（若已设计） |
| App OTA 尚未确认 | 新镜像异常或掉电 | 按 OTA Data、版本与签名策略回退可启动镜像 |
| 更改安全版本或撤销 Key | 旧恢复镜像永久失效 | 事先验证替代路径；不可用时隔离，不宣称可恢复 |

应对每一个不可逆操作之前与之后安排受控断电验收。本文无真实产线验证数据；任何烧写脚本和电源要求仍需具体板卡、芯片 revision 和 OTP 工具供应商资料支持。

<a id="05-keys"></a>
## 08. 多公钥选择、撤销及轮换

### 8.1 为什么支持多个可信公钥？

目的是在一个签名密钥失陷或不再使用后，仍然存在另一条已建立的信任路径。并非所有设备必须烧满三个摘要，也不是三个公钥联合验签。可以在量产时预置未来备用签名密钥的摘要；未使用的逻辑 Digest Slot 在 ESP-IDF 默认策略下应被撤销，以阻止日后未授权增加信任根。`CONFIG_SECURE_BOOT_ALLOW_UNUSED_DIGEST_SLOTS` 是显式放宽此限制的配置；该配置同时影响首次启动时 Bootloader 与 App 启动检查。官方文档说明 `esp_secure_boot_init_checks()` 会检查空槽状态；保留空槽必须有额外的生命周期授权和威胁评估。[R1]、[R22]官方文档建议已使用的逻辑 Digest 编号从 0 开始连续分配。[R1]

### 8.2 ROM 如何知道当前使用哪个公钥？

没有必要设置一个永远唯一的“当前公钥”寄存器：签名块携带公钥，eFuse 提供可接受的信任集合。ROM 检查签名块与有效摘要的关联，排除撤销项，只对符合条件的签名进行验证。官方说明 Key 按逻辑编号顺序处理，但不表示已经撤销的 Key 仍然可被使用。[R1]

例：三个摘要预置为 D0、D1、D2。

| Key | 摘要存在 | Revoke | 是否可信 |
|---|---|---:|---|
| K0 | 是 | 1 | 否 |
| K1 | 是 | 0 | 是 |
| K2 | 是 | 0 | 是 |

即便一个镜像携带 K0 的正确签名，K0 已撤销就不能依它通过验证；K1、K2 仍然可以用于合法的新签名。

### 8.3 保守密钥轮换（官方 OTA 方案）

假设 K0 失陷，计划切换至 K1：

1. 工厂已为当前二级 Bootloader 附上 K0、K1 对应的有效签名，并为芯片配置相关摘要。
2. 厂商发布由 K1 签名的新 App；现有系统下载并验证新 App，切换 OTA 分区并重启。
3. 新 App 确认其运行状态，并验证现有 Bootloader 也可以由 K1 通过验签。
4. 使用 `esp_ota_revoke_secure_boot_public_key()` 撤销 K0（不可逆）。
5. 后续 Boot ROM 拒绝用 K0 建立信任，K1（及其他未撤销且已配置的 Key）仍有效。

注意：官方轮换流程与 App 运行有效性确认是不同检查，实际产品应将两者协调安排。若 Bootloader 只有 K0 的有效签名，直接撤销 K0 可能使 ROM 再也无法启动它。密钥轮换时还要确保替代 App 及恢复镜像不依赖已撤销密钥。[R1]、[R5]

### 8.4 Aggressive Key Revocation

当 Secure Boot 已经启用、且 `SECURE_BOOT_AGGRESSIVE_REVOKE=1` 时，ROM 在官方规定的最终签名验证失败条件下可永久撤销相应的 Key Digest。签名块格式异常或镜像摘要不匹配并不是此自动撤销的触发条件。它不是通用的故障注入检测器，也不保证捕获错误地返回“验证成功”的异常。[R1]

**分析**：它提高反复失败的代价，同时带来永久失去信任根、拒绝服务和变砖风险。如果所有有效 Key 被撤销，则不存在可用的替代根。是否启用应依据具体物理威胁及可用性要求决定，而非无条件启用。

### 8.5 信任槽状态机（逻辑模型）

```text
              配置用途及根摘要、确认读回并保护
EMPTY ──────────────────────────────────────► ACTIVE
  │                                             │
  │ 撤销空槽（默认安全策略）                       │ 授权撤销/满足 ROM 激进撤销条件
  ▼                                             ▼
REVOKED ◄───────────────────────────────────────┘
                 不可逆；不再接受该逻辑根
```

| 逻辑状态 | 摘要 | Revoke | 可用性 | 约束 |
|---|---|---:|---|---|
| EMPTY | 未配置该逻辑用途 | 0 | 不可信 | 工厂按策略配置或撤销；非默认保留策略需授权 |
| ACTIVE | 正确配置、用途匹配 | 0 | 可参与签名验证 | 摘要和用途保护；尚需签名正确 |
| REVOKED | 可能存在，也可能未分配 | 1 | 不可使用 | 此逻辑槽不可恢复 |
| INCONSISTENT | 配置或保护状态异常 | 任意 | 不应建立额外信任 | 自研设计需定义隔离/拒绝行为 |

上述状态是逻辑建模，并非 C3 内部 RTL 状态编码。ACTIVE 本身不意味着“只允许最新一个 Key”；多个有效根可以并存。当前 Key 与预置备用 Key 的区别是产品签发策略，硬件信任集合不自动强制唯一现役 Key。

### 8.6 密钥使用与轮换检查点

官方建议在工厂给 Bootloader 附上设备生命周期内预期所需的多个签名；App 通常只用当前生产签名密钥，备用私钥隔离存放。多个签名建议独立产生、独立保管。密钥切换前应核对备用摘要已存在且未撤销、当前 Bootloader 可被备用 Key 验证、恢复镜像仍可用、目标 App 已通过验证及产品确认；撤销后进行复位验证并记录状态。[R1]

重要：如果旧签名密钥已经泄露，旧 Key 签名不能作为认证“谁有权授权撤销或更新”的充分证据。轮换过程需要独立的发布授权和设备受信状态；具体控制协议属于产品设计，本文不声称 C3 自动提供这项授权服务。


### 8.7 四种编号及极端配置（D/P/U）

| 名称 | 示例 | 语义 |
|---|---|---|
| Physical Key Block | BLOCK_KEY4 | OTP 物理存储块 |
| Digest Slot | DIGEST1 | 由 Key Purpose 标识的逻辑信任根，撤销针对这一逻辑根 |
| Signature Block | 镜像 sector 内的 block0 | 含完整公钥及该镜像签名的记录 |
| Active Signing Key | 发布平台当前 K1 | 产品签发策略，非硬件唯一现役寄存器 |

示例：物理 KEY4 具有 DIGEST1 用途，签名块 0 携带 K1 的完整公钥，计算摘要与 DIGEST1 匹配时才取得信任资格。不能仅凭签名块 0 推断它对应 DIGEST0。官方撤销 API 参数应依据逻辑根编号的实际语义核对，不能用物理 block 编号或镜像内相对位置随意替代（R1/R5；具体 API 实现仍需固定 tag 验证）。

对于自研 MCU，建议在工厂禁止重复 Key Purpose、重复根摘要、已撤销根重新分配，以及不完整的密钥用途配置；如果两个未撤销逻辑槽引用相同公钥，撤销一个槽并不必然使那个公钥从所有可接受路径消失。因此应验证所要撤销的公钥指纹不再匹配任何合规根。这是集合语义分析，不是声称 C3 对重复根的实际行为已经确认。所有可信根均撤销时，没有可用的原 Secure Boot 信任路径，需按预先设计的恢复策略处理，不允许自动回退成未验签启动。

### 8.8 固件签发端的可信流程（D/P）

```text
Verified build (ELF -> unsigned padded image)
  -> release approval + input hash / version / target metadata
  -> signing server / HSM (private key stays outside device/build machine)
  -> RSA-PSS signature (+ public key)
  -> verify signature locally + assemble signature block / CRC / sector
  -> validate root fingerprint and artifact manifest
  -> controlled manufacturing or OTA distribution
  -> device trust-root check + RSA-PSS verification
```

官方 R1 支持远程签发、预计算签名及 `idf.py secure-sign-data` 等工具，可以禁用 `CONFIG_SECURE_BOOT_BUILD_SIGNED_BINARIES` 使构建不依赖私钥。R25 描述 HSM/PKCS#11 集成；具体命令选项及格式要以固定 esptool 版本为准。外部签名需覆盖已 secure-padded 的完整输入，使用正确 hash、MGF1 与 salt length；用预计算签名时需区分原始签名、已散列输入及再次 Hash 的错误。不要把生产私钥写入 CI 日志、构建目录、设备 Flash/eFuse 或源码库。

| 工序 | 输出/审核条件（P） |
|---|---|
| 构建 | 芯片型号、revision 约束、IDF/tool commit、sdkconfig、分区布局、未签名填充镜像摘要 |
| 授权 | 产品/版本/目标范围与签发策略；独立审批、签发日志、备用 Key 隔离 |
| 签发 | 私钥操作留在受控签发端；输出原始签名、公钥标识，不导出秘密私钥 |
| 组装 | 检验签名，按 §5 格式生成 block 与 sector；正确根摘要、实际镜像布局、ABI |
| 交付 | 保存已签名产物 SHA-256、根指纹、签名 Key ID、安全版本、构建和签发证据 |
| 撤销 | 暴露事件触发产品独立授权；评估设备有效根、启动链和恢复产物；确认后更新并记录 |

R1 的远程签名段落提及 partition table data，标准外部 enablement R9 只要求 Bootloader/App 镜像签名；R5 的常规分区表保护与 OTA 流程也不能据此推导 ROM 会验证普通分区表公钥签名。这一文档表述差异需结合选定源码与实际分区类型确认；自研产品须为非 App/Bootloader 资产另定完整性政策。不要把主机能签任意文件等同于设备端实际强制认证该文件。

# Part V — Secure Firmware Update | 安全升级

<a id="07-ota"></a>
## 09. OTA、回滚与防降级

### 9.1 OTA 签名检查与启动检查

正常 Secure Boot + OTA 流程（如启用 Rollback 则执行末尾确认）：App 下载候选镜像 → 写入备用 OTA 分区并验证候选镜像 → 更新 OTA Data → 复位 → ROM 验证 Bootloader → Bootloader 再次验证 App → 若配置了回滚确认，App 自检并确认运行状态。验签失败可根据分区、状态及安全策略尝试其他合法镜像。[R1]、[R5]

所谓“仅验证签名 OTA 而不开硬件 Secure Boot”是另一种软件方案，并不建立 ROM 强制信任链，也不适合直接等同于有物理安全要求的完整 Secure Boot。其信任来源及多签名支持也不同，应查阅相应官方设置。[R1]

### 9.2 为什么签名成功还需要 Anti-Rollback？

旧版固件可能由正确的私钥签名，却包含已知安全漏洞。App Anti-Rollback 通过最低安全版本条件补足这一点：

```text
app.secure_version >= efuse.SECURE_VERSION
```

| 数据来源 | 字段 |
|---|---|
| 已签名 App 描述结构 | esp_app_desc_t.secure_version |
| 芯片 eFuse | SECURE_VERSION（BLOCK0，起始 bit 142，16 bit） |
| 配置 | CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK |
| 编译期版本配置 | CONFIG_BOOTLOADER_APP_SECURE_VERSION |

16-bit 字段采用统计已烧写为 1 的位数（popcount）表示安全版本，而非普通二进制数字。完整字段支持版本 0～16，不能支持 65535 次递增；如配置缩小有效位宽，容量进一步减少。示例：0x0000=0、0x0001=1、0x0003=2、0x0007=3、0xFFFF=16（示例位排列不是对所有可能烧写顺序的要求）。[R4]、[R5]

产品版本不应与安全版本强制一一对应：功能 OTA 可以保持安全版本，只在确需阻止旧固件时提高最低安全版本。

### 9.3 OTA 成功确认与 eFuse 更新

假设 eFuse 安全版本为 3，旧 App 为 3，新 App 为 4。

| 阶段 | eFuse | 新 App | 旧 App 可回滚？ |
|---|---:|---|---|
| 下载和校验 | 3 | 候选 | 可以，若满足其他启动条件 |
| 首次启动 | 3 | PENDING_VERIFY | 可以，若旧 App 仍合法 |
| 自检失败 | 3 | INVALID / ABORTED（依路径） | 可以，若存在有效旧 App |
| 自检成功并确认 | 4 | VALID | 版本 3 不可再启动 |

在相应 OTA 回滚确认配置下，`esp_ota_mark_app_valid_cancel_rollback()` 确认 App 有效并更新安全版本；失败时可请求回滚，但必须存在其他符合所有策略的候选镜像。初始 OTA Data 等特定串口首装路径可能由 Bootloader 直接更新 eFuse，不能将“所有场景都等待自检”当作绝对规则。[R5]

**范围限制**：标准 ESP-IDF App Anti-Rollback 由二级 Bootloader 执行，不等同于 ROM 对二级 Bootloader 的防降级。如果威胁模型允许替换为仍可信签名的旧 Bootloader，需要另外评估 Bootloader 的版本策略。不可将该功能视为整个启动链的普遍防降级机制。

### 9.4 Flash 资产保护和 App / Bootloader 更新矩阵

**版本已核对：ESP-IDF v6.1.1。** Secure Boot v2 的多公钥章节以工厂预签名、非 OTA 更新二级 Bootloader 为其基准设计；同版本 OTA 文档另将 Bootloader、Partition Table 的更新列为 Unsafe Update Mode（临时分区下载后再复制到目标，掉电可能不可恢复），与 App A/B 更新能力不同。因此不能将“Bootloader 不支持 OTA”扩展成所有版本和所有路径均禁止更新的硬件定律，也不能假设 C3 自动具备可恢复的安全 Bootloader OTA。实际是否支持、更新授权、复制验证、恢复引导和兼容条件必须选择明确 IDF 配置并核对源码/实机。[R1]、[R5]、[R20]

| 对象 | 官方保护 / 更新路径 | 不应作出的推断 |
|---|---|---|
| Bootloader | ROM 验签；工厂签名和受限重刷，其他更新路径按版本确认 | App 的安全版本能自动限制 Bootloader；任何升级都有 A/B 恢复 |
| App OTA_0/OTA_1 | 签名、OTA 选择及可选 Anti-Rollback | 签名成功必定运行正确或已解决所有物理风险 |
| Partition Table | 标准格式有 MD5 校验；常规 Secure Boot 外部工作流不要求签名该文件；可被 Flash Encryption 覆盖 | MD5 是授权签名；开 FE 就具有分区表认证 |
| OTA Data | 管理选择与状态；两个 sector 提高写入可靠性 | 状态字段等价于可信版本根或私钥签名 |
| Data partitions | 依据加密、应用认证及更新策略分别保护；指定 subtype 可选签名 OTA 更新 | Secure Boot 自动认证所有数据分区的每一次读取 |

启用 App Anti-Rollback 时，官方 OTA 文档要求不使用 `factory` 和 `test` App subtype；恢复分区方案必须同时接受这项限制。数据分区的可选签名校验配置在 v6.1.1 文档中为 `CONFIG_SECURE_SIGNED_DATA_PARTITION`，面向指定 subtype 的 OTA 签名更新（并非通用运行时完整性检查）。[R5]、[R9]、[R19]

### 9.5 OTA 确认与密钥撤销的联合提交（建议）

| 对象 | 更新前检查 | 永久提交之前 | 提交后条件 |
|---|---|---|---|
| App 内容 | 可信签名、镜像边界、目标槽容量、版本 | 首启自检，旧槽仍可恢复 | 当前 App VALID |
| SECURE_VERSION | 候选版本满足当前 eFuse | 确认业务自检及最低版本递增确有必要 | 旧槽若低版本则不可执行 |
| Key Revoke | 新 Key 未撤销，已预置并可认证 Bootloader | 新 App 与恢复路径不依赖旧 Key；授权撤销 | 旧 Key 永久不可信 |
| Bootloader/分区布局 | 独立版本与兼容策略 | 验证恢复入口、写擦范围、掉电处理 | ROM 启动和后续 App 验证仍完整 |

版本提升、旧根撤销都不可逆；不要在同一次升级中把二者简单作为可回滚事务。应依据产品策略定义先决条件、批量部署和异常恢复。


### 9.6 按配置区分 OTA 状态及永久提交（D/P）

| 模式 | 新 App 状态 | 确认/回滚语义 |
|---|---|---|
| Rollback disabled（默认） | UNDEFINED | NEW/PENDING_VERIFY 不使用；不具备上述单次试运行确认机制 |
| `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE` | NEW → PENDING_VERIFY；确认 → VALID | 自检失败显式 INVALID；未确认便重启可成为 ABORTED；仅回退到可合法启动的镜像 |
| Rollback + Anti-Rollback | 上述状态，另要求 app.secure_version>=eFuse | 低安全版本即便签名正确亦不可启动；在约定确认流程更新最低版本；特殊首装路径另见 R5 |

```text
目标 App 被可信新 Key 签发并验证
 -> 写备用槽，选中并复位
 -> 若启用 rollback：NEW -> PENDING_VERIFY
 -> 产品自检通过，确认 App 合法且可用（处理 rollback 流程）
 -> 验证备用根可认证现有 Bootloader；检查可用 App/恢复镜像
 -> 评估/执行安全版本永久提交及旧根撤销（根据实际版本和依赖顺序）
 -> 重启检查目标配置、启动链、版本及撤销状态
```

R5 的 `esp_ota_revoke_secure_boot_public_key` 文档明确要求在 rollback 逻辑之后调用。不能仅凭新 App 验签或首次启动即撤销旧根，亦不能假定撤销与版本更新是可回滚事务。如果 `esp_ota_mark_app_valid_cancel_rollback()` 与 Anti-Rollback 配合自动推进安全版本，产品必须在调用它之前检查旧槽失效的影响；新旧信任根的过渡需由独立发布授权控制。任何失败时都不得降低已提交版本或恢复已撤销 Key。精确 API 返回值、eFuse 写入时机与断电结果须在固定实现/实物上验证。

# Part VI — Security Hardening | 安全加固

<a id="08-encryption"></a>
## 10. Flash Encryption

### 10.1 与 Secure Boot 的区别

| 能力 | Secure Boot v2 | Flash Encryption |
|---|---|---|
| 固件真实性 | 验签时提供 | 不提供签名认证 |
| 明文机密性 | 不提供 | 提供存储机密性 |
| XIP 每次取指认证 | 不提供 | XTS 不提供 MAC/Tag |
| 密钥 | RSA 公钥摘要，非秘密 | 256-bit XTS Key，秘密 |

ESP32-C3 使用 **XTS-AES-128**，总共 256 bit 密钥（两个 128-bit AES Key 分别用于数据与 Tweak），不是单个 AES-256 Key。数据与物理 Flash 地址相关，XTS Data Unit 为 128 bytes；TRM 描述的手动加密操作支持 16 或 32 bytes，涉及地址及单元内位置。仅靠 XTS 不提供密码学认证、防同址旧密文重放或实时完整性保护。[R2]、[R3]、[R15]

### 10.2 数据路径

```text
签名并生成明文镜像 → 硬件加密写入 → 外部 Flash 密文
                                      ↓ 读取
                                XTS-AES 自动解密 ← eFuse Key（硬件路径）
                                      ↓
                               Cache/MMU/明文数据 → CPU
```

签名验证对象是正确解密后的镜像及对应签名块；设备可以使用各自独立的 Flash 加密密钥，同时分发相同的签名 OTA 镜像，写入加密分区时进行设备端加密。CPU 通常无法直接读取受保护的 XTS Key，但运行时有相应权限的软件可能读取解密后的镜像明文。不能将 Key 不可读等同于运行时固件不可读。[R3]

### 10.3 eFuse 与使能模式

- `KEY_PURPOSE_n=XTS_AES_128_KEY`（4）；相应 Key Block 需要读写保护。**C3 外部使能官方流程明确提示 BLOCK9（BLOCK_KEY5）不能用于 XTS_AES Key。** 因此分配不能简单理解为所有六个 Key Block 都能用于任意用途。[R9]
- `SPI_BOOT_CRYPT_CNT` 为 3 bit，已烧写为 1 的位数为奇数则加解密开启，偶数则关闭。示例 000/011 关闭，001/111 开启。
- Development Mode 保留一定的开发重烧能力；Release Mode 采用更严格的写保护及下载手动加密限制。
- 默认加密的重要分区包括二级 Bootloader、Partition Table、App、OTA Data 和 NVS Key 分区等；普通 NVS 数据采用专门 NVS Encryption 机制，不能简单将所有 Flash 分区视为已自动加密。[R3]

**安全边界**：乐鑫建议 Secure Boot 与 Flash Encryption 同时开启，以增加验签后外部 Flash 内容篡改（TOCTOU）攻击的难度。但 XTS 本身没有认证能力，不能宣称彻底解决所有运行时篡改或物理攻击。量产 Release 模式、逐设备密钥、恢复策略及接口限制均需进一步评估。[R1]、[R3]

<a id="09-debug"></a>
## 11. JTAG、下载模式及其他启动入口

### 11.1 关联 eFuse

| 字段 | 功能 |
|---|---|
| DIS_PAD_JTAG | 禁止 Pad/GPIO JTAG |
| DIS_USB_JTAG | 禁止 USB JTAG |
| SOFT_DIS_JTAG | 可通过 HMAC 认证恢复的软禁用 |
| DIS_DOWNLOAD_MODE | 禁止下载模式 |
| ENABLE_SECURITY_DOWNLOAD | 切换至受限下载模式 |
| DIS_USB_SERIAL_JTAG_DOWNLOAD_MODE | USB Serial/JTAG 下载模式控制 |
| DIS_FORCE_DOWNLOAD | 限制软件强制进入下载模式 |
| DIS_DOWNLOAD_ICACHE | 限制下载模式 Cache 使用 |
| DIS_DOWNLOAD_MANUAL_ENCRYPT | 限制下载模式手动加密 |
| DIS_DIRECT_BOOT | 关闭 Direct Boot（旧称 DIS_LEGACY_SPI_BOOT） |

默认 ESP-IDF 安全配置会在启用 Secure Boot/Flash Encryption 时禁用 JTAG；这属于硬件安全策略的配置，而非 RSA 算法必然要求。[R1]、[R2]、[R7]、[R9]

### 11.2 JTAG Hard Disable 与 Soft Disable

Hard Disable 对相应接口采用不可逆禁用；Soft Disable 借助 HMAC 硬件，经过认证后可以临时恢复接口（不能解除永久禁用）。系统复位或清除认证结果后重新禁用。HMAC_DOWN_JTAG（6）/HMAC_DOWN_ALL（5）可用于相应 Key Purpose，秘密密钥需要读保护。芯片硬件检查认证结果，不由 App 自行决定比较成功。官方描述的是固定消息 HMAC 认证，并非自带随机挑战的防重放协议；如需维护认证、Token 生命周期或逐设备授权，需要产品层设计。[R2]、[R6]

### 11.3 Normal / Secure / Disabled Download

| ENABLE_SECURITY_DOWNLOAD | DIS_DOWNLOAD_MODE | 模式 |
|---:|---:|---|
| 0 | 0 | 普通下载 |
| 1 | 0 | Secure Download |
| 任意 | 1 | 下载禁用 |

Secure Download 限制寄存器、RAM 读写和任意 RAM 程序执行等能力，保留有限的 Flash 写入/擦除及获取安全状态等操作；当前 esptool 的支持列表没有 `read-flash`，TRM 和工具文档相关描述存在口径差异，不应据此宣称任意 Flash 读取可用。`DIS_DOWNLOAD_MODE` 优先于受限模式。[R2]、[R8]

Secure Download 并不等价于每次 Flash 写操作都经过密码认证；完整 Secure Boot 在随后启动时依然检查签名。未经授权擦除 Flash 仍可能造成可用性损失。Direct Boot 是不同的启动模式，官方 TRM 指出不支持 Secure Boot，因此应在安全配置中明确禁用，而不能推断开启安全启动后一定位于可绕过状态。[R2]、[R9]

**维修策略**：如果永久关闭 JTAG/Download，Flash Encryption Key 又仅存在芯片内而无备份，并且所有可启动镜像都损坏，则普通现场重烧可能无法恢复。产品需要在工厂安全、OTA A/B、合法维护通道和设备可用性之间明确权衡。

<a id="10-memory"></a>
## 12. PMP、PMS、World Controller 与 ePMP

这部分是启动后硬件权限保护的配套讨论，不属于 Secure Boot v2 的签名格式或验签条件。

### 12.1 ESP32-C3 的 PMS 是 RISC-V 标准吗？

不是。PMP（Physical Memory Protection）是 RISC-V 特权架构定义的机制；PMS（Permission Control）及 World Controller 是 ESP32-C3 的 SoC 机制。World 0/1 也不等同于 RISC-V M/U-mode。[R2]、[R12]

乐鑫 TRM 第 14 章给出的引入 PMS 的原因：C3 CPU PMP 只有最多 16 个区域，复杂的内存/外设访问管理可能需要更多区域；而 CPU PMP 也无法直接约束 GDMA。PMS 负责补充相关资源的权限控制。[R2]

```text
                      World Controller
                            │
CPU ──► PMP ──► PMS ──► 对应内存及外设资源
                  ▲
GDMA ─────────────┘（涉及所支持的内存访问路径）
```

CPU 在 PMP 检查后还需经过对应的 PMS 权限检查；上图不是所有总线地址的精确硬件连线，也不是宣称所有 DMA 请求均由同一 PMS 统一处理。

### 12.2 为什么不使用 ePMP（Smepmp）？

| 功能 | Smepmp（ePMP） | ESP32-C3 PMS |
|---|---|---|
| 规范 | RISC-V 标准扩展 | 芯片专有 |
| CPU 访问限制 | 支持，包含进一步的 M-mode 策略 | 支持相应访问路径 |
| GDMA 等独立 Master | 不能直接约束 | 支持相关内存权限 |
| World 0/1 | 不定义 | 定义相关权限语义 |
| PMP Entry 数量 | 不自动增加 | 以 SoC 资源控制补充 |

Smepmp v1.0 定义 `mseccfg` 三个重要控制位：bit 0=MML、bit 1=MMWP、bit 2=RLB。MML 支持按 M-mode、S/U-mode 及共享区域区分规则；MMWP 使未匹配规则的 M-mode 访问默认拒绝；RLB 用于受控地绕过规则锁定，方便可信阶段进行重配置。RLB=1 不等于绕过访问检查；RLB=0 且存在锁定位为 1 的 Entry 时，不能再将 RLB 置 1，直至 PMP Reset。MML/MMWP 置 1 后也有不可逆至 PMP Reset 的约束。[R12]

**官方事实 vs 分析**：乐鑫说明了 PMS 的必要性；没有从公开资料中确认 C3 为什么没有选用 Smepmp，也不能以成本、时间、性能等理由代替官方依据。

OpenTitan 只作为对比：其使用 ePMP 限制启动时可执行区域，先验证 ROM_EXT 再开放其执行权限。启动配置可采用 MMWP=1、RLB=1、MML=0，并按后续阶段需要重配置；不是所有阶段都必须设 MML=1 或永久锁死全部 Entry。独立总线访问控制仍然需要。OpenTitan 不是本 Wiki 的分析主体，仅供对比。[R16]

**自研 MCU 建议**：如 CPU 支持 Smepmp，可以使用标准 CPU 侧访问保护，另以 Bus Firewall/Memory Access Control 约束 DMA 和其他 Master；需要根据可信阶段重配置、M/U-mode、异常入口及实际内存布局设计最终锁定策略。此处不是 ESP32-C3 的官方配置描述。

<a id="11-fault"></a>
## 13. 故障注入防护及安全边界

安全算法与正确执行安全算法是不同层面的要求。电压、时钟等故障注入可能造成系统状态、控制流或数据读取错误；侧信道可能泄露敏感信息。RSA-PSS 数学安全性并不自动意味着能抵御所有物理攻击。

### 13.1 官方已确认的相关机制

| 机制 | 作用与限制 |
|---|---|
| eFuse 冗余及 RS 纠错 | 数据可靠性；不是密码学认证 |
| 公钥摘要写保护 | 防止根摘要被普通配置流程更改 |
| WR_DIS_RD_DIS | 减少把可信公钥摘要配置为不可读的异常状态风险 |
| Aggressive Key Revocation | 特定 ROM 验签失败后永久撤销；不等于通用故障检测 |
| JTAG/Download 限制 | 缩小授权外的调试及启动入口 |
| Flash Encryption | 增加外部存储直接读出及某些篡改的难度，不提供 XTS 数据认证 |

**专用检测器**：乐鑫 AR2026-005 公告把 ESP32-C3 列为未集成专用 Power Glitch Detector 的早期芯片之一。C3 Datasheet 仍列有 clock glitch detection 等功能；必须把电源毛刺检测、时钟检测、普通 brownout 检测区分开，不能一概而论称芯片没有任何检测，也不能把它们视为一个完整的抗 FI 认证。[R10]、[R11]

### 13.2 厂商已经公开的物理安全漏洞

官方公告 **AR2023-007**（公告日期 2024-01-05）确认 ESP32-C3/ESP32-C6 存在涉及相关功耗分析（CPA）、故障注入（FI）及 Boot ROM 软件缺陷的组合型物理安全问题，可影响 Secure Boot 和 Flash Encryption 的保障，存在秘密泄露风险。公告发布时称没有相应软件或硬件修复，另提出物理防护、独立设备秘密等降低风险的建议。本文没有验证后续每一种芯片修订或每个产品的修复状态，不应据该公告推断所有设备的最新状态。[R17]

这类问题属于实现与威胁模型边界，不等于 RSA-3072 或 AES 算法被数学破解。安全评估应同时考虑攻击者能力、实际芯片修订、硬件封装、固件漏洞和安全配置。

### 13.3 未确认的实现与自研防护建议

公开资料未足以确认 ESP32-C3 Boot ROM 是否实现特定的验签指令冗余、独立双重比较、随机延时或其他指令级控制流加固；此次没有验证 ROM 指令路径、RTL 或测试结果。因此不能把这些当作官方已实现功能。

对自研 MCU，可将电源/时钟异常检测、关键状态冗余、故障安全复位、已验证区域的执行权限约束、敏感状态清理和带故障的验收测试列为候选需求。具体措施要有攻击模型、失效响应和证据支持，不只是功能名。若需强物理保护或认证，还需要评估真正的器件级防护能力。

### 13.4 安全配置审计与证据等级

除了是否烧写 SECURE_BOOT_EN，还必须审核构建配置是否保留了跳过正常验签的开发选项，例如官方 Bootloader 文档描述的 `CONFIG_BOOTLOADER_SKIP_VALIDATE_IN_DEEP_SLEEP` 需在关闭 Secure Boot 或启用不安全相关选项的条件下才可用；生产配置不得未经审核开启此类放宽项。[R20]、[R22]

| 安全论断 | 当前证据 | 本版本结论 |
|---|---|---|
| 公钥摘要输入为 776 bytes | 固定版官方格式表 R1 | 已确认文档层机制 |
| ROM/Bootloader 两段验签 | R1/R9 | 已确认文档层职责，不等于源码/RTL 实现全部已确认 |
| 空槽默认撤销且允许显式放宽 | 固定版 R1/R22 | 已确认，纳入量产状态和测试 |
| eFuse 共享保护组 | 固定版 R4/TRM | 已确认关键组，不把示例清单当完整寄存器表 |
| 有专用 Secure Boot RTL 验签引擎 | Datasheet 框图标签 | 未确认内部架构；不据图推导具体 IP |
| 每个安全分支均有 FI 冗余或随机化 | 无可验证 ROM 实现 | 未确认；不能作为防护承诺 |
| 量产流程能在所有故障点恢复 | 无实机验收 | 不成立为默认假设 |


### 13.5 关键配置—持久状态—检查点（v6.1.1 文档基线）

下表按 R1/R3/R5/R8/R22 将跨章节的关联集中；默认值仅在明确来源时列出。Kconfig 是构建选择，不等于 eFuse 当前读回值；尤其外部量产流程不会因为编译参数自动保证设备已进入正确持久状态。

| Kconfig / 控制项 | 默认或适用条件 | eFuse/持久状态关联 | 工程检查 |
|---|---|---|---|
| CONFIG_SECURE_BOOT / CONFIG_SECURE_BOOT_V2_ENABLED | 目标支持时显式启用 | SECURE_BOOT_EN | 核对构建、持久状态和非法镜像拒绝 |
| CONFIG_SECURE_BOOT_BUILD_SIGNED_BINARIES | 本地签发或远程签发选择 | 无直接位 | 已交付 Bootloader/App 签名符合设备根 |
| CONFIG_SECURE_BOOT_ALLOW_UNUSED_DIGEST_SLOTS | 默认关闭；潜在不安全选项 | KEY_REVOKE0..2、KEY_PURPOSE | 首启/运行时审计空槽与保护 |
| CONFIG_SECURE_BOOT_ENABLE_AGGRESSIVE_KEY_REVOKE | 默认关闭 | SECURE_BOOT_AGGRESSIVE_REVOKE | 只在已定义 ROM 失败情况下撤销；可报废样片验收 |
| CONFIG_SECURE_BOOT_V2_ALLOW_EFUSE_RD_DIS | 默认关闭 | WR_DIS bit0/RD_DIS | 根摘要可读、秘密受保护、未来需求已审查 |
| CONFIG_SECURE_BOOT_ALLOW_SHORT_APP_PARTITION | 默认关闭；潜在不安全选项 | 无直接位 | MMU 分区长度、尾部未验证空间检查 |
| CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE | 默认关闭 | OTA Data 状态 | 核对 NEW/PENDING_VERIFY/VALID/INVALID/ABORTED 是否适用 |
| CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK | 显式配置；与 rollback 配合 | SECURE_VERSION | 安全版本容量、共享 WR_DIS18、不可逆更新 |
| CONFIG_BOOTLOADER_APP_SECURE_VERSION | 产品版本策略 | App 描述字段、SECURE_VERSION | 签发/发布版本一致与拒绝低版本 |
| CONFIG_SECURE_FLASH_ENC_ENABLED | 产品选择 | SPI_BOOT_CRYPT_CNT、XTS Key/Purpose、RD_DIS/WR_DIS | 密文、Key 保护、启动路径和设备绑定 |
| CONFIG_SECURE_FLASH_ENCRYPTION_MODE_DEVELOPMENT / RELEASE | 开发与量产分开 | 加密计数/下载等限制 | 禁止未评审开发例外进入生产 |
| CONFIG_SECURE_SIGNED_DATA_PARTITION | 指定 data subtype 的 OTA 签名检查 | 复用已配置根摘要 | 4KiB 填充、签名验证；非运行时认证 |
| CONFIG_BOOTLOADER_SKIP_VALIDATE_IN_DEEP_SLEEP | 仅适用官方允许的不安全/非强制验签条件 | 无直接位 | 明确睡眠复位威胁模型，生产不开放未审核例外 |
| JTAG/Download/Direct Boot 相关策略 | 按产品与官方工作流 | §11.1 各字段 | 各接口实际允许/拒绝行为及售后恢复 |

R22 还定义潜在不安全选项的可见条件，不能在任意 `sdkconfig` 假定每个选项都可独立选取。构建检查记录 `sdkconfig` 与最终固件 Hash；工厂检查实际 eFuse 状态、合法/非法镜像测试及接口策略。若使用 master 分支源码，其配置符号可能已变化（如 data OTA 相关），不据其改写 v6.1.1 的文档基线。

# Part VII — Verification & References | 验证与资料

<a id="13-test"></a>
## 14. 验收测试及待确认事项

### 14.1 验收测试矩阵（建议）

以下是围绕设备自身授权安全验证的预期结果，未执行实机测试。一次性 eFuse 行为应先在仿真或安排可报废样机上验证，物理故障测试须在授权实验室按安全流程开展。

| ID | 测试场景 | 预期行为 |
|---|---|---|
| T01 | 合法 Bootloader + 合法 App | 按配置启动 |
| T02 | 镜像内容或签名被修改 | 拒绝相应镜像 |
| T03 | 非可信公钥签名 | 不允许通过信任检查 |
| T04 | 已撤销公钥签名 | 不允许通过，即使签名数学上有效 |
| T05 | 多签名中仍存在有效可信签名 | 根据真实 Key/镜像条件允许启动 |
| T06 | 签名块格式、长度、CRC 异常 | 按规范拒绝异常块 |
| T07 | 正常 OTA + 重启 | 下载期及启动期验证均生效 |
| T08 | 新 App 自检失败 | 仅回滚到仍合法的可启动 App |
| T09 | App 安全版本低于 eFuse | 防降级启用时拒绝 |
| T10 | 高安全版本 App 确认成功 | 按对应流程提高最低安全版本 |
| T11 | 密钥轮换 | 替代 Key 验 Bootloader/App 成功后旧 Key 不再被信任 |
| T12 | 读保护、写保护验证 | 不可读取受保护秘密；不可修改被锁定状态 |
| T13 | 安全下载/永久禁用配置 | 接口行为符合已烧写 eFuse 策略 |
| T14 | 量产首次启动受控断电 | 按定义的安全恢复策略处理；不得误宣称绝对可恢复 |
| T15 | 加密分区 OTA 与重启 | 写入及解密后验证符合策略 |
| T16 | 内存/外设权限测试 | CPU 与其他 Master 的访问符合各保护模块能力 |
| T17 | 授权环境下的异常安全响应验证 | 安全失败策略符合规格，记录实际覆盖范围 |

### 14.2 尚未闭环的内容

- ROM 的精确实现、各安全分支指令级行为、Secure Boot 模块的内部硬件连接、可见或不可见寄存器：需要相应官方实现材料或经过验证的芯片/ROM 分析。
- ESP-IDF 在选定固定 tag 下的逐函数调用图、配置变更及首次烧写的原子性：需要对明确版本源码逐行核实。本文没有假定 master 分支在未来不变。
- 对具体芯片 ECO、量产选项、Flash 大小、分区布局及应用威胁模型的适配：需要产品输入和实物验收。
- 已知安全公告是否在每一实际型号/修订上缓解：需查相应勘误与最新公告，不能将 Secure Boot v2 自动等同于安全认证。

结论：**ESP32-C3 Secure Boot v2 的公开机制分析已基本覆盖；从设计和实现层面还需要独立的工程闭环。** 本 Wiki 不将此前用于解释的示例图或其他芯片的做法认定为 ESP32-C3 的实际硬件实现。

### 14.3 需求—威胁—不变量—测试追踪表

测试编号沿用原 Wiki T01～T17；下表新增条件及可观测结果。所有项当前为“待执行”，不代表通过。设计批准前要进一步补充测试环境、IDF commit、芯片 revision、输入文件摘要、日志及实物记录。

| 需求 | 威胁 / 不变量 | 测试 | 判定证据 |
|---|---|---|---|
| HW-01 | TH-01 / INV-01 | T01、T02、T13 | 复位入口及镜像签名日志；非法镜像不能获执行 |
| HW-02 | TH-02/03/04 / INV-02、03 | T03、T04、T11、T12、T18、T19 | OTP before/after 及拒绝结果；空槽不能被当成已授权根 |
| HW-03 | TH-02/05 / INV-02、06 | T12、T19 | 根摘要可读且写保护；秘密不被普通路径读出 |
| HW-04 | TH-01 / INV-01、02 | T02、T05、T06、T20 | 签名及散列 reference 向量；非法输入/超时没有误接受 |
| HW-05 | TH-06 / INV-04、05 | T13、T16 | 启动模式/调试状态及实际访问结果 |
| HW-06 | TH-01/08 / INV-01 | T06、T15、T21 | 镜像边界、PC/映射范围、越界拒绝日志 |
| HW-07 | TH-07/09 / INV-04、05 | T14、T17、T22 | 掉电点、复位/错误结果及隔离记录 |
| FW-01 | TH-01 / INV-01 | T06、T21 | 长度、入口、对齐、分段边界及签名格式测试 |
| FW-02 | TH-01/02/03 / INV-01、02、05 | T01～T06、T11、T18、T20 | 签名块/Key Slot 选择及负向量结果 |
| FW-03 | TH-03/04/07 / INV-03、05 | T07～T11、T22、T23 | OTA 状态、最低版本、撤销及可用替代路径 |
| PR-01 | TH-02/07 / INV-03、04 | T12、T14、T18、T19、T22 | 工厂配置单、回读、合法启动、失败隔离记录 |

新增测试用例（逻辑行为/规格验收）：

| ID | 测试场景 | 预期 |
|---|---|---|
| T18 | EMPTY、ACTIVE、REVOKED 各状态及空槽默认策略 | 无效槽不提供信任；默认空槽撤销按配置验证；撤销不可逆 |
| T19 | 读保护/写保护与共享 WR_DIS 组依赖 | 根摘要保持可读；秘密Key受保护；未来需要的计数和撤销位能按授权策略继续使用 |
| T20 | 固定 Hash/PSS 已知答案及错误长度/错误填充/运算错误 | 正确向量通过，异步错误/超时不被误接受 |
| T21 | 边界长度、超过 ROM 缓冲区、分区重叠、签名覆盖与 XIP 执行边界 | 拒绝无效配置，不执行未验证区域 |
| T22 | 每个 Provisioning Gate 的断电、不可逆更新和恢复决策 | 不降低安全策略；能恢复则按合法路径恢复，否则记录并隔离 |
| T23 | Bootloader/Partition Table 更新方式、版本及恢复能力 | 区别 App A/B 与 Unsafe Update；不作未实现的安全恢复承诺 |

通过条件必须在测试计划中细化，例如预计日志类别、测试故障点、错误返回、可执行的镜像/恢复入口、eFuse 最终状态。安全缺陷需要由研发和安全负责人审核，在确认修复或接受残余风险后才能关闭。

### 14.4 Host reference self-test（H）

本次主机运行下述独立 Python 参考测试，使用 `cryptography` 生成临时测试密钥，无生产密钥、无芯片访问。验证 SHA、CRC、PSS、LE/BE 转换、Montgomery 参数及信任/摘要/签名负面条件；测试数据是一段模拟 padded image，不是 C3 可启动镜像。下述严格格式检查是候选主机验收策略，不代表 C3 ROM 对每个字段的确切检查。

```python
import hashlib, struct, zlib, hmac
from cryptography.hazmat.primitives.asymmetric import rsa, padding, utils
from cryptography.hazmat.primitives import hashes
from cryptography.exceptions import InvalidSignature
sha=lambda x: hashlib.sha256(x).digest()
crc=lambda x: zlib.crc32(x)&0xffffffff
le=lambda n,k: n.to_bytes(k,'little')
pss=padding.PSS(mgf=padding.MGF1(hashes.SHA256()),salt_length=32)

def with_crc(payload):
    assert len(payload)==1196
    return payload+le(crc(payload),4)+bytes(16)

def verify(image, block, roots):
    # Strict host-test policy, not a reconstruction of ROM field checks.
    if len(block)!=1216 or block[:4]!=bytes([0xe7,2,0,0]): return False
    if le(crc(block[:1196]),4)!=block[1196:1200] or block[1200:]!=bytes(16): return False
    if not any(hmac.compare_digest(sha(block[36:812]),d) for d in roots): return False
    if not hmac.compare_digest(sha(image),block[4:36]): return False
    n=int.from_bytes(block[36:420],'little'); e=int.from_bytes(block[420:424],'little')
    if n.bit_length()!=3072 or n%2==0 or e<3 or e%2==0: return False
    if block[424:808]!=le(pow(2,6144,n),384): return False
    if block[808:812]!=le((-pow(n,-1,2**32))%2**32,4): return False
    try:
        rsa.RSAPublicNumbers(e,n).public_key().verify(block[812:1196][::-1],sha(image),pss,utils.Prehashed(hashes.SHA256()))
    except (InvalidSignature, ValueError): return False
    return True

# H-01: known answers, independent of random test key.
assert sha(b'abc').hex()=='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
assert crc(b'123456789')==0xcbf43926
print('H-01 SHA256/CRC32 known answers: PASS')
key=rsa.generate_private_key(public_exponent=65537,key_size=3072)
n,e=key.public_key().public_numbers().n,key.public_key().public_numbers().e
r=pow(2,6144,n); mp=(-pow(n,-1,2**32))%2**32
assert (n*mp+1)%2**32==0 and 0<=r<n
keydata=le(n,384)+le(e,4)+le(r,384)+le(mp,4)
assert len(keydata)==776
root=sha(keydata)
print('H-02 Montgomery relation, serialized root length: PASS')
image=b'host-test-only'+bytes([0xff])*(65536-len(b'host-test-only'))
sig=key.sign(sha(image),pss,utils.Prehashed(hashes.SHA256()))
block=with_crc(bytes([0xe7,2,0,0])+sha(image)+keydata+sig[::-1])
sector=block+bytes([0xff])*(4096-len(block))
assert len(sector)==4096 and len(block)==1216
assert verify(image,block,[root])
print('H-03 RSA-PSS / LE serialization / block & sector: PASS')
assert not verify(image,block,[sha(b'other key')])
assert not verify(image,block,[])  # model: no unrevoked authorized roots
assert verify(image,block,[sha(b'other key'),root])
print('H-04 matching/unknown/empty trusted root set: PASS')
assert not verify(bytes([image[0]^1])+image[1:],block,[root])
assert not verify(image,block[:1215],[root])
assert not verify(image,block[:1196]+bytes(4)+block[1200:],[root])
print('H-05 modified image / truncated block / CRC error: PASS')
bad=bytearray(block[:1196]); bad[812]^=1
assert not verify(image,with_crc(bytes(bad)),[root])
# Correct CRC but wrong PSS parameters, independent of key digest.
wrong=key.sign(sha(image),padding.PSS(mgf=padding.MGF1(hashes.SHA256()),salt_length=0),utils.Prehashed(hashes.SHA256()))
assert not verify(image,with_crc(block[:812]+wrong[::-1]),[root])
print('H-06 modified signature with recomputed CRC / wrong salt: PASS')
```

本次运行输出（6 个检查组均通过）：

```text
H-01 SHA256/CRC32 known answers: PASS
H-02 Montgomery relation, serialized root length: PASS
H-03 RSA-PSS / LE serialization / block & sector: PASS
H-04 matching/unknown/empty trusted root set: PASS
H-05 modified image / truncated block / CRC error: PASS
H-06 modified signature with recomputed CRC / wrong salt: PASS
```

复现环境：Python 3 + cryptography 50.0.0；每次生成新的测试 RSA 密钥和签名，字节内容会变化。固定 SHA/CRC KAT 可独立复现。此脚本并不实现 C3 MMU、eFuse 烧写、实际 esptool 的完整构建链或 ROM，因此不得把 H-01..H-06 的结果标为芯片 T24/T25 已通过。

### 14.5 芯片级验收用例细化（P：未执行）

统一前置条件：选择 C3 ECO≥3 和实际 IDF/tool commit；使用授权开发样机、按测试隔离不可逆 OTP 状态；记录镜像 SHA256、sdkconfig、分区 CSV、eFuse 读回、实际 reset reason 和 UART/调试等允许的观察证据。每项测试要记录实际 PASS/FAIL/BLOCKED/NA，不以“预期通过”代替实测。所有生产不可逆操作由经过批准的官方工具及产线流程执行。

| Case | 前置及输入 | 动作/观察点 | 可判定通过条件 |
|---|---|---|---|
| T24 | 默认 SB、64KiB 对齐 App、签名后页尾保持擦除 | 合法镜像启动；对独立样机提供签名后页尾非擦除数据的负向测试 | 默认策略拒绝违反页尾检查的候选镜像；不得执行未认证数据；记录配置与失败证据 |
| T25 | RSA/SHA reference 向量、已知摘要 | 使用授权外设自检或 ROM 认可的测试镜像；对照 Hash/模幂、PSS 结果与超时 | 正确向量一致；错误编码不被误接受；Done!=Verify success |
| T26 | 独立样机、重复用途/摘要或缺失 Key | 在主机配置检查器/仿真拒绝非规范配置；必要时用报废样机研究 C3 行为 | 自研量产拒绝冲突；C3 实际行为记录，不预设唯一性检查 |
| T27 | RD_DIS 默认/例外两类测试设备 | 对比构建、读回、密钥使用及保护控制（不导出秘密） | 默认不可继续改变 RD_DIS；例外按文档和产品约束；根摘要保持可用 |
| T28 | OTP 控制器读错误、纠错/不可纠正状态的仿真或授权测试 | 检查 read-complete、status、错误记录、启动决策 | 自研异常不新增信任；C3 ROM 是否检查每个错误标志待观察 |
| T29 | 分别关闭与开启 Rollback，合法旧/新 App | 记录 OTA Data、首次重启、自检确认/不确认后的状态 | 关闭时不依赖 NEW/PENDING_VERIFY；开启时按状态机处理，恢复镜像仍符合签名/版本 |
| T30 | 多签名 Bootloader，旧/新有效 Key，OTA 恢复路径 | 新 Key 更新并完成回滚逻辑；检查替代启动链后撤销旧根并重启 | 旧根不再参与信任；新根可启动；实际持久状态一致；未确认时不提前撤销 |
| T31 | 受控签发端与可重复构建 | 记录构建/签发输入摘要、Key 指纹、镜像格式；验签与错 Key 输入 | 交付物可验证，签发输入与最终镜像一致；私钥不会进入设备或构建产物 |
| T32 | 候选 ROM/RTL 仿真，异常长度/入口/区间与 DMA 策略 | 验证预认证读取/写入范围、交接入口与执行许可 | 越界在副作用前拒绝；未验证对象不能被执行；无异常路径绕过权限 |

### 14.6 Review 追踪与证据交付

| 需求/Review | 测试 | 所需证据与状态 |
|---|---|---|
| HW-04/FW-02 / RV-02 | T20/T25、§14.4 H-01..H-06 | 主机参考测试已运行；C3 外设/ROM 未运行 |
| HW-06/FW-01 / RV-01/RV-05 | T21/T24/T32 | Flash layout、MMU 页、RAM 区间/权限与失败日志；待执行 |
| HW-02/HW-03/PR-01 / RV-03/RV-04 | T18/T19/T26/T27/T28 | 上下电读回、保护/ECC、实际可信根集合；待执行 |
| FW-03 / RV-06 | T07–T11/T29/T30 | OTA Data 状态、签名、版本及撤销 before/after；待执行 |
| PR-01 / RV-07/RV-08 | T31、§13.5 | build/sign metadata、config audit、现场恢复记录；待执行 |
| HW-01/HW-05/HW-07 / RV-05/RV-09 | T13/T14/T17/T22/T32 | ROM/RTL 仿真、真实芯片及授权故障验证；待执行 |

**签核门槛**：本文件完成技术研究层面的 Review 修订；没有足够证据关闭 ROM 精确路径、eFuse 内部设计/时序或硬件性能等待确认项。冻结 IDF 与 esptool 版本、获得芯片实测及硬件设计输入前，不作为生产签核规格。建议工程输出分别包含 ROM software specification、OTP/crypto/boot 硬件接口规格、版本化签发/量产流程、验证报告。保持 ESP32-C3 为研究对象，不扩展至无关 SoC。

<a id="14-references"></a>
## 15. 官方参考资料

本文主要基线固定为 ESP-IDF v6.1.1（官方版本化 URL）、ESP32-C3 TRM v1.4。Datasheet、esptool、NIST 与安全公告链接按其各自发布形式保留；未锁定工具版本和源码 commit 的内容仅作资料参考，不是已执行的工程验证。

| 编号 | 资料 | 重点章节 |
|---|---|---|
| R1 | [ESP32-C3 Secure Boot v2 — ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/security/secure-boot-v2.html) | Secure Boot Process、Signature Block、Secure Padding、eFuse Usage、Key Revocation |
| R2 | [ESP32-C3 Technical Reference Manual](https://documentation.espressif.com/esp32-c3_technical_reference_manual_en.pdf) | Ch.1 CPU；Ch.3 System and Memory；Ch.4 eFuse；Ch.7 Boot；Ch.14 PMS；Ch.15 WCL；Ch.19–23 HMAC/RSA/SHA/DS/XTS-AES（以正文标题为准） |
| R3 | [Flash Encryption — ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/security/flash-encryption.html) | eFuses、Encryption Process、Release Mode、OTA |
| R4 | [eFuse Manager — ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-reference/system/efuse.html) | 字段表、编码、读写保护、安全版本 API |
| R5 | [OTA — ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-reference/system/ota.html) | 回滚状态机、Anti-Rollback、安全版本限制 |
| R6 | [HMAC Accelerator — ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-reference/peripherals/hmac.html) | HMAC for Enabling JTAG |
| R7 | [JTAG with Flash Encryption or Secure Boot](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-guides/jtag-debugging/tips-and-quirks.html) | 调试限制 |
| R8 | [esptool: Basic Commands (ESP32-C3)](https://docs.espressif.com/projects/esptool/en/latest/esp32c3/esptool/basic-commands.html) | Commands Supported in Secure Download Mode |
| R9 | [Security Features Enablement Workflows](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/security/security-features-enablement-workflows.html) | 外部量产流程及相关 eFuse |
| R10 | [ESP32-C3 Datasheet](https://documentation.espressif.com/esp32-c3_datasheet_en.pdf) | SoC 功能框图及 Components and Power Domains（Fig.4-2） |
| R11 | [Espressif AR2026-005](https://documentation.espressif.com/AR2026-005_Security_Advisory_Concerning_AES_Key_Recovery_Using_Voltage_Fault_Injection_on%20ESP32-S3_EN.html) | 早期 SoC（包括 C3）电源毛刺检测能力说明 |
| R12 | [RISC-V Smepmp v1.0](https://docs.riscv.org/reference/isa/priv/smepmp.html) / [Machine-Level ISA](https://docs.riscv.org/reference/isa/priv/machine.html) | MML/MMWP/RLB、PMP 权限 |
| R13 | [RFC 8017 — PKCS #1 v2.2](https://www.rfc-editor.org/rfc/rfc8017) | RSASSA-PSS，§8.1、§9.1 |
| R14 | [NIST FIPS 180-4](https://csrc.nist.gov/pubs/fips/180-4/upd1/final) | SHA-256 |
| R15 | [NIST SP 800-38E](https://csrc.nist.gov/pubs/sp/800/38/e/final) | XTS-AES 机密性与认证边界 |
| R16 | [OpenTitan Secure Boot](https://opentitan.org/book/doc/security/specs/secure_boot/) / [ROM Memory Protection（Draft）](https://opentitan.org/book/sw/device/silicon_creator/rom/doc/memory_protection.html) | 对比用途：ePMP 执行权限策略 |
| R17 | [Espressif AR2023-007 官方 PDF](https://www.espressif.com/sites/default/files/advisory_downloads/AR2023-007%20Security%20Advisory%20Concerning%20Bypassing%20Secure%20Boot%20and%20Flash%20Encryption%20using%20CPA%20and%20FI%20attack%20on%20ESP32-C3%20and%20ESP32-C6%20EN.pdf) | 物理攻击安全公告，2024-01-05 |
| R18 | [ESP-IDF 官方源码仓库](https://github.com/espressif/esp-idf) | 后续锁定版本的源码审计（本文仅核对 master 的若干片段） |
| R19 | [Partition Tables](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-guides/partition-tables.html) | 默认地址、MD5、分区类型 |
| R20 | [Bootloader](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-guides/bootloader.html) | ROM buffer 上限、Flash 布局、跳过验签配置边界 |
| R21 | [App Image Format](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-reference/system/app_image_format.html) | 镜像头、段、描述结构及校验 |
| R22 | [Configuration Options Reference](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-reference/kconfig-reference.html) | 安全配置项及默认策略 |
| R23 | [esptool Firmware Image Format](https://docs.espressif.com/projects/esptool/en/latest/esp32c3/advanced-topics/firmware-image-format.html) | 镜像格式、普通 checksum 与 simple hash |
| R24 | [esptool espsecure implementation (master)](https://github.com/espressif/esptool/blob/master/espsecure/__init__.py) | `_get_sbv2_rsa_primitives`, `generate_rsa_signature_block`, CRC and PSS；非固定版本证据 |
| R25 | [esptool espsecure remote signing](https://github.com/espressif/esptool/blob/master/docs/en/espsecure/index.rst) | HSM、PKCS#11 及签发流程；master，按实际工具版本确认 |
| R26 | [ESP-IDF bootloader_utility.c (master)](https://github.com/espressif/esp-idf/blob/master/components/bootloader_support/src/bootloader_utility.c) | 二级 Bootloader 启用调用；非 ROM 实现 |
| R27 | [ESP-IDF esp_ota_ops.c (master)](https://github.com/espressif/esp-idf/blob/master/components/app_update/esp_ota_ops.c) | OTA 验证路径片段；非固定 tag 全量审计 |

[R1]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/security/secure-boot-v2.html
[R2]: https://documentation.espressif.com/esp32-c3_technical_reference_manual_en.pdf
[R3]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/security/flash-encryption.html
[R4]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-reference/system/efuse.html
[R5]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-reference/system/ota.html
[R6]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-reference/peripherals/hmac.html
[R7]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-guides/jtag-debugging/tips-and-quirks.html
[R8]: https://docs.espressif.com/projects/esptool/en/latest/esp32c3/esptool/basic-commands.html
[R9]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/security/security-features-enablement-workflows.html
[R10]: https://documentation.espressif.com/esp32-c3_datasheet_en.pdf
[R11]: https://documentation.espressif.com/AR2026-005_Security_Advisory_Concerning_AES_Key_Recovery_Using_Voltage_Fault_Injection_on%20ESP32-S3_EN.html
[R12]: https://docs.riscv.org/reference/isa/priv/machine.html
[R13]: https://www.rfc-editor.org/rfc/rfc8017
[R14]: https://csrc.nist.gov/pubs/fips/180-4/upd1/final
[R15]: https://csrc.nist.gov/pubs/sp/800/38/e/final
[R16]: https://opentitan.org/book/sw/device/silicon_creator/rom/doc/memory_protection.html
[R17]: https://www.espressif.com/sites/default/files/advisory_downloads/AR2023-007%20Security%20Advisory%20Concerning%20Bypassing%20Secure%20Boot%20and%20Flash%20Encryption%20using%20CPA%20and%20FI%20attack%20on%20ESP32-C3%20and%20ESP32-C6%20EN.pdf
[R18]: https://github.com/espressif/esp-idf
[R19]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-guides/partition-tables.html
[R20]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-guides/bootloader.html
[R21]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-reference/system/app_image_format.html
[R22]: https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-reference/kconfig-reference.html
[R23]: https://docs.espressif.com/projects/esptool/en/latest/esp32c3/advanced-topics/firmware-image-format.html

[R24]: https://github.com/espressif/esptool/blob/master/espsecure/__init__.py
[R25]: https://github.com/espressif/esptool/blob/master/docs/en/espsecure/index.rst
[R26]: https://github.com/espressif/esp-idf/blob/master/components/bootloader_support/src/bootloader_utility.c
[R27]: https://github.com/espressif/esp-idf/blob/master/components/app_update/esp_ota_ops.c

---
本 Wiki 供后续 Secure Boot Architecture Specification、Boot ROM Software Specification 和安全验收计划编写使用。
