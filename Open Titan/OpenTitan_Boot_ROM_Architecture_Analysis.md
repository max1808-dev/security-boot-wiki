# OpenTitan Boot ROM 整体架构分析

> **版本：draft 0.2**
>
> **研究对象：** 用户提供的 `sw.rar` 源码快照中的 OpenTitan Earl Grey `earlgrey_rom`。
>
> **研究边界：** 只分析 Mask Boot ROM 的架构、启动决策和它直接调用的软件接口。ROM_EXT、BL0、Owner Firmware、操作系统及其内部实现不属于本文分析对象。被 Boot ROM 调用的公共库和硬件只在解释 ROM 架构关系所必需的范围内说明，不展开其内部实现。

## Change History

| 版本      | 变更                                                                                                                                                                                            |
|-----------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| draft 0.1 | 建立 Boot ROM 的整体软件架构图、启动流程图、源码模块边界和后续分析范围。                                                                                                                        |
| draft 0.2 | 按《芯片架构分析方法与 Wiki 编写规范》重写。从芯片启动需求和信任边界出发，补充架构决策、ePMP 选型原因、Policy 分类与职责、候选镜像决策规则、失败路径、软硬件分工、验证证据及源码/设计文档差异。 |

------------------------------------------------------------------------

# 1. 研究目标与系统边界

## 1.1 Boot ROM 在芯片中的定位

OpenTitan 的 `rom/README.md` 将 Mask ROM 定义为 Reference Secure Boot 的第一个启动阶段：芯片复位后首先执行，代码在晶圆制造时写入 ROM，普通软件无法修改。

Boot ROM 的任务不是运行最终应用，而是为 ROM_EXT 建立安全启动条件，并判断 NVM 中的 ROM_EXT 是否允许在当前芯片上执行。

因此，Boot ROM 的核心职责可以概括为：

1.  从 CPU 复位入口开始执行不可修改的代码；
2.  建立早期运行环境和内存访问保护；
3.  判断进入 Bootstrap 还是正常启动；
4.  正常启动时读取启动状态并选择 ROM_EXT 候选镜像；
5.  检查 Manifest、启动约束、授权密钥和镜像签名；
6.  验证通过后，按 Manifest 配置执行区域和必要的密钥上下文；
7.  完成最终安全检查，将控制权交给 ROM_EXT；
8.  启动流程出现不可恢复错误时进入 Shutdown。

**核心架构问题：** 芯片复位时，NVM 中的固件还不能被默认信任。必须由一段不可被普通软件替换的代码，建立“先验证、后开放执行”的信任链。

## 1.2 本文包含与不包含的内容

| 类别               | 本文范围                                                                                                                                  |
|--------------------|-------------------------------------------------------------------------------------------------------------------------------------------|
| Boot ROM 自身代码  | `rom_start.S`、`earlgrey_rom.c`、`rom_state.c`、`rom_epmp*.S/C`、`boot_policy*.c`、`bootstrap.c`、`sigverify_*.c`、`rom_isrs.c`、`rom.ld` |
| 直接调用的软件依赖 | Boot Data、Manifest、签名验证、ePMP State、NVM Controller、Key Manager DPE、OTBN Boot Services、Shutdown、sec_mmio、CFI 和相关驱动        |
| 相关硬件           | Ibex/ePMP、ROM、SRAM、NVM、OTP、Lifecycle、GPIO、Pinmux、Entropy/CSRNG/EDN、Watchdog、Reset Manager、Key Manager DPE、OTBN 等             |
| 不展开             | ROM_EXT/BL0 的内部启动策略、后续固件、密码学算法内部实现、硬件 IP RTL                                                                     |

## 1.3 三类对象必须分开

| 对象类别            | 定义                                           | 例子                                                          |
|---------------------|------------------------------------------------|---------------------------------------------------------------|
| Boot ROM 代码       | 编译进 Mask ROM、由 CPU 执行的固件             | `rom_start.S`、`earlgrey_rom.c`                               |
| Boot ROM 的软件依赖 | Boot ROM 调用但不一定位于 `rom/` 目录中的代码  | `boot_data_read()`、`manifest_check()`、`nvm_ctrl_exec_set()` |
| Boot ROM 使用的硬件 | 最终执行访问控制、存储、密码学或复位动作的硬件 | ePMP CSR、NVM Controller、OTP、Key Manager DPE                |

不能因为某个函数被 `earlgrey_rom.c` 调用，就把其整个实现归为 `rom/` 目录中的代码；也不能把软件配置策略误写成硬件自动具备的能力。

## 1.4 源码版本说明

本次依据用户上传的 `sw.rar`。压缩包未包含 Git 元数据，因此本文不能给出可复现的 Git commit SHA。源码定位使用仓库相对路径、函数名和当前文件行号；行号仅对应本次压缩包中的文件版本。

构建文件 `sw/device/silicon_creator/rom/BUILD` 中的 `earlgrey_rom` 目标要求 Earl Grey Top，因此本文结论不应自动推广到所有 OpenTitan Top 或未来分支。

------------------------------------------------------------------------

# 2. 从芯片设计角度定义 Boot ROM 的问题

## 2.1 启动时系统处于什么状态？

在 Boot ROM 开始工作时：

- CPU 已经从复位向量进入 Mask ROM；
- Mask ROM 是不可由普通软件修改的代码；
- NVM 中可能存放 ROM_EXT，也可能没有有效镜像或镜像已损坏；
- OTP 保存芯片配置、Lifecycle 状态和签名授权相关信息；
- SRAM、NVM、MMIO 等资源需要在启动过程中被访问；
- 此时还没有经过 Boot ROM 验证的 ROM_EXT 可以被信任。

所以不能采用“从 NVM 取出第一条指令并执行”的普通启动方式。必须先由可信代码检查候选镜像，再允许 CPU 执行它。

## 2.2 Boot ROM 要解决的核心问题

| 设计问题               | 不解决时的具体后果                                                | Boot ROM 需要的能力                        |
|------------------------|-------------------------------------------------------------------|--------------------------------------------|
| 启动代码本身如何可信   | 如果第一阶段也放在可改写 NVM，攻击者可以替换验证程序本身          | 不可修改的 Mask ROM 作为信任起点           |
| 未验证代码如何禁止执行 | 即使软件计划先验签，错误跳转或故障注入仍可能让 CPU 取指未验证代码 | CPU 侧硬件执行权限控制                     |
| 哪个镜像应该先尝试     | 双槽中可能存在不同版本或不同安全版本的镜像                        | 明确、确定的候选排序规则                   |
| 旧版本固件如何拒绝     | 攻击者可能把设备降级到存在已知漏洞的旧版本                        | 最低安全版本约束                           |
| 谁有权签署固件         | 攻击者可以自行生成密钥并给恶意镜像签名                            | OTP 授权密钥、密钥状态和 Lifecycle 约束    |
| 固件验证成功后如何交接 | 仅验证签名不等于 CPU 已受到正确的执行权限约束                     | ePMP、NVM 执行控制、最终配置检查           |
| 首选镜像损坏怎么办     | 单一镜像失败可能导致设备无法启动                                  | 候选回退策略                               |
| 如何首次烧录或恢复     | 出厂时 NVM 可能没有有效 ROM_EXT；故障后也可能需要重写             | 受 GPIO Strap 和 OTP 约束的 Bootstrap 分支 |
| 关键检查失败怎么办     | 继续执行可能让不可信状态进入下一阶段                              | 错误收敛到 Shutdown                        |

## 2.3 信任边界

```mermaid
flowchart TB
    subgraph TRUST["可信启动边界"]
        ROM["Mask Boot ROM<br/>晶圆制造时固化、普通软件不可修改"]
        OTP["OTP / Lifecycle<br/>授权配置与生命周期状态"]
        ROM -->|"读取并依据其策略执行"| OTP
    end

    subgraph UNTRUST["初始不可信的软件存储"]
        NVM["NVM 中的 ROM_EXT 候选镜像<br/>Slot A / Slot B"]
    end

    ROM -->|"读取 Manifest、测量镜像、验证签名"| NVM
    ROM -->|"验证成功后开放限定执行区域"| NVM
    ROM -->|"验证失败：不交接执行"| FAIL["Shutdown"]
```

**图中关系解释：**

- Mask ROM 是第一阶段信任起点；
- OTP/Lifecycle 为 Boot ROM 提供密钥授权和设备状态输入；
- NVM 中的 ROM_EXT 在验证前只是候选数据，不因存在于设备中就自动可信；
- 只有经过 Boot ROM 验证并完成权限配置的区域，才获得后续执行机会。

这里的信任关系只描述 Boot ROM 到 ROM_EXT 的交接，不代表 ROM_EXT 后续所有软件都自动可信。

------------------------------------------------------------------------

# 3. 整体架构：从需求映射到软件模块

## 3.1 Boot ROM 软件架构图

```mermaid
flowchart TB
    subgraph ROM["Mask Boot ROM 软件边界"]
        direction TB

        subgraph EARLY["A. 复位入口与早期运行环境"]
            START["rom_start.S<br/>复位入口、早期硬件初始化"]
            EPMP_INIT["rom_epmp_init.S<br/>在主 SRAM 访问前配置 ePMP"]
            CRT["C Runtime<br/>清零 .bss、设置 SP、Shadow Stack、mtvec"]
            START --> EPMP_INIT --> CRT
        end

        MAIN["B. 主入口<br/>earlgrey_rom.c : rom_main()"]
        FSM["ROM State FSM<br/>rom_state.c / rom_state.h<br/>状态表在 earlgrey_rom.c"]
        INIT["rom_init()<br/>建立 ROM 运行期配置"]
        BOOT_CHECK["Bootstrap 请求判断<br/>rom_state_bootstrap_check()"]

        BOOTSTRAP["C. Bootstrap 分支<br/>rom/bootstrap.c"]

        subgraph NORMAL["D. 正常 ROM_EXT 启动分支"]
            TRY["rom_try_boot()"]
            BOOT_DATA["读取 Boot Data<br/>boot_data_read()"]
            POLICY["候选镜像策略<br/>boot_policy_manifests_get()"]
            ADMIT["Manifest 准入与 Anti-Rollback<br/>boot_policy_manifest_check()"]
            VERIFY["镜像测量与签名验证<br/>rom_verify()"]
            IMM["可选不可变区域验证<br/>rom_verify_immutable_section()"]
            HANDOFF["验证后安全交接<br/>rom_boot()"]
            TRY --> BOOT_DATA --> POLICY --> ADMIT --> VERIFY --> IMM --> HANDOFF
        end

        EPMP_RUNTIME["ePMP 运行期权限管理<br/>rom_epmp.c"]
        KEY_AUTH["OTP 公钥读取、密钥状态与 Lifecycle 授权<br/>sigverify_otp_keys.c / sigverify_keys_*.c"]
        PRECHECK["启动前一致性检查<br/>rom_pre_boot_check()"]
        SHUTDOWN["错误收敛<br/>shutdown_finalize()"]

        CRT --> MAIN --> FSM --> INIT --> BOOT_CHECK
        BOOT_CHECK -->|"请求 Bootstrap"| BOOTSTRAP
        BOOT_CHECK -->|"正常启动"| TRY
        VERIFY -. "调用密钥授权" .-> KEY_AUTH
        INIT --> EPMP_RUNTIME
        HANDOFF --> EPMP_RUNTIME
        HANDOFF --> PRECHECK
        FSM -->|"任一状态/Hook 返回错误"| SHUTDOWN
        BOOTSTRAP -->|"协议返回错误"| SHUTDOWN
        TRY -->|"候选验证或交接最终失败"| SHUTDOWN
    end

    subgraph DEPS["ROM 调用的软件依赖（实现位于 rom/ 目录之外）"]
        direction TB
        D1["Boot Data / Manifest"]
        D2["Signature Verification"]
        D3["ePMP State / CFI / sec_mmio"]
        D4["NVM Controller / OTP / Lifecycle Drivers"]
        D5["Key Manager DPE / OTBN Boot Services"]
        D6["Bootstrap Protocol / Shutdown"]
    end

    subgraph HW["硬件资源（不是 ROM 软件模块）"]
        direction TB
        H1["Ibex CPU / ePMP"]
        H2["ROM / SRAM / NVM"]
        H3["OTP / Lifecycle"]
        H4["GPIO / Pinmux / UART"]
        H5["Entropy Source / CSRNG / EDN"]
        H6["Watchdog / Reset Manager / Alert Handler"]
        H7["Key Manager DPE / OTBN / HMAC / KMAC"]
    end

    BOOT_DATA -.-> D1
    POLICY -.-> D1
    ADMIT -.-> D1
    VERIFY -.-> D2
    KEY_AUTH -.-> H3
    KEY_AUTH -.-> D4
    HANDOFF -.-> D5
    HANDOFF -.-> D4
    EPMP_INIT -.-> H1
    EPMP_RUNTIME -.-> H1
    START -.-> H2
    START -.-> H4
    START -.-> H5
    START -.-> H6
    INIT -.-> D3
    INIT -.-> D4
    INIT -.-> H3
    INIT -.-> H4
    INIT -.-> H6
    PRECHECK -.-> D3
    PRECHECK -.-> H6
    BOOTSTRAP -.-> D6
    SHUTDOWN -.-> D6
    VERIFY -.-> H7
```

## 3.2 架构图中每一层为什么存在？

| 层                       | 设计目的                                                       | 主要实现                                   |
|--------------------------|----------------------------------------------------------------|--------------------------------------------|
| 复位入口与早期环境       | 在 C 代码和主 SRAM 使用前建立最低限度的硬件状态及访问边界      | `rom_start.S`、`rom_epmp_init.S`           |
| 主入口与状态机           | 将 ROM 启动组织为明确阶段，并为阶段钩子和 CFI 检查提供统一框架 | `rom_main()`、`rom_state.c`                |
| ROM 初始化               | 根据复位原因、Lifecycle、OTP 建立启动期外设和软件状态          | `rom_init()`                               |
| Bootstrap 分支           | 支持首次编程、开发调试和恢复，不让烧录协议混入正常验签路径     | `bootstrap.c` + Bootstrap Library          |
| Boot Data 与 Boot Policy | 为候选选择和 Anti-Rollback 提供可信度检查及决策输入            | `boot_data_read()`、`boot_policy.c`        |
| 镜像认证                 | 确认 ROM_EXT 满足 Manifest 约束且签名由授权密钥生成            | `rom_verify()`、`sigverify_*.c`            |
| 安全交接                 | 认证后建立 Key Manager 上下文、映射地址、开放限定执行权限      | `rom_boot()`、`rom_epmp.c`、NVM Controller |
| Shutdown                 | 任何不可恢复错误都不能继续执行未经确认的状态                   | `shutdown_finalize()`                      |

**边界说明：** `rom/` 目录中是 Boot ROM 的入口和策略组织代码；Boot Data、Manifest、签名算法、NVM Controller、Key Manager、Shutdown 等实现由公共库和驱动提供。硬件资源也不属于 ROM 软件模块。

------------------------------------------------------------------------

# 4. 启动控制流程：CPU 实际经历哪些阶段？

## 4.1 完整控制流程

```mermaid
flowchart TD
    A["CPU Reset<br/>进入 _rom_start_boot"] --> B{"OTP ROM_EXEC_EN 允许执行？"}
    B -->|"否"| HALT["WFI 停止执行"]
    B -->|"是"| C["早期硬件初始化<br/>Watchdog / AST / Entropy / SRAM"]
    C --> D["rom_epmp_init()<br/>建立初始 ePMP 权限"]
    D --> E["C Runtime 初始化<br/>.bss / SP / Shadow Stack / mtvec"]
    E --> F["rom_main()"]
    F --> G["rom_state_fsm_walk()"]
    G --> H["Init State<br/>rom_init()"]
    H --> I["BootstrapCheck State"]
    I --> J{"Bootstrap 请求成立？"}
    J -->|"是"| K["Bootstrap State<br/>bootstrap()"]
    K --> K1["SPI 编程协议<br/>由 Bootstrap Library 实现"]
    K1 -->|"正常 RESET 命令"| RESET["芯片复位"]
    K1 -->|"错误返回"| SD["shutdown_finalize()"]

    J -->|"否"| L["BootRomExt State<br/>rom_try_boot()"]
    L --> M["读取 Boot Data"]
    M --> N["取得 Slot A / Slot B Manifest"]
    N --> O["按版本规则排序"]
    O --> P["验证首选候选"]
    P --> Q{"Manifest / 签名 / 可选不可变区验证通过？"}
    Q -->|"是"| R["rom_boot()"]
    Q -->|"否"| S["验证备用候选"]
    S --> T{"备用候选验证通过？"}
    T -->|"是"| R
    T -->|"否"| SD

    R --> U["Keymgr DPE / 地址映射 / ePMP RX"]
    U --> V["rom_pre_boot_check()"]
    V --> W["NVM Controller 开放执行"]
    W --> X["可选不可变 ROM_EXT 入口"]
    X --> Y["ROM_EXT 入口"]
    Y --> Z["控制权离开 Boot ROM"]

    G -->|"状态或 Hook 返回错误"| SD
    R -->|"交接配置错误"| SD
```

### 图的关键边界

1.  Bootstrap 是与正常 ROM_EXT 启动并列的分支，不是正常验签流程中的一个步骤。
2.  正常启动路径先读取 Boot Data，再取得两个候选 Manifest。
3.  第一个候选的验证失败，才尝试第二个候选。
4.  候选验证成功后进入 `rom_boot()`；如果交接配置失败，错误向外返回并进入 Shutdown，不再回头尝试另一个候选。
5.  成功跳转到 ROM_EXT 后，Boot ROM 的启动流程结束。

## 4.2 第一阶段：汇编入口 `rom_start.S`

入口符号：`_rom_start_boot`。

主要顺序：

| 顺序 | 动作                                           | 为什么在 C 主程序之前做                                  |
|------|------------------------------------------------|----------------------------------------------------------|
| 1    | 检查 OTP `CREATOR_SW_CFG_ROM_EXEC_EN`          | 如果配置不允许执行 ROM，则停在 WFI，不进入后续启动流程   |
| 2    | 使能 Watchdog Bark NMI、配置 PWRMGR Reset 请求 | 让早期启动具备异常停滞后的复位路径                       |
| 3    | 根据复位原因决定是否跳过部分 Watchdog 配置     | 低功耗唤醒时 AON IP 状态可能保留，不应按冷启动重复初始化 |
| 4    | 按 OTP 配置 RSTMGR 信息采集                    | 为后续故障诊断收集复位/CPU 信息                          |
| 5    | 清除机器定义的中断使能位                       | 避免继承不符合 ROM 预期的中断状态                        |
| 6    | 按 OTP 初始化 AST、Jitter Clock                | 让时钟/模拟子系统进入 ROM 所需状态                       |
| 7    | 配置熵源、CSRNG、EDN0                          | 为 SRAM scrambling 和后续随机数使用建立熵能力            |
| 8    | 按 OTP 配置 SRAM key renew、初始化和 readback  | 在主 SRAM 使用前完成必要的 SRAM 初始化                   |
| 9    | 清零通用寄存器（保留已设置的 GP）              | 清理 CPU 可见的早期状态                                  |
| 10   | 调用 `rom_epmp_init()`                         | 在主 RAM 访问前建立 ePMP 访问边界                        |
| 11   | 建立 C Runtime                                 | 清零 `.bss`、设置 SP、Shadow Stack、`mtvec`              |
| 12   | `tail rom_main`                                | 进入 C 主启动状态机                                      |

源码定位：`rom/rom_start.S:143-195`、`224-251`、`355-497`、`498-589`。

**架构决策 AD-BOOT-01：为什么先做 ePMP，再使用主 SRAM？**

- 设计问题：C Runtime 初始化 `.bss`、设置栈和后续函数调用都需要访问 SRAM。
- 设计要求：不能先大量使用主 RAM，之后才建立访问权限边界。
- 当前选择：`rom_epmp_init()` 在 `.bss` 清零和 SP 设置之前执行；源码注释明确要求它必须早于主 RAM 访问。
- 结果：C 主程序开始运行时，CPU 已经处于预先定义的内存访问规则下。
- 代价：汇编早期代码必须能在没有有效栈、TP 等 C Runtime 状态时完成工作，初始化顺序也必须严格维护。

## 4.3 第二阶段：ROM 初始化 `rom_init()`

源码：`earlgrey_rom.c:180-323`。

`rom_init()` 不是镜像验证函数。它的作用是把芯片从“刚进入 ROM”准备成“可以安全执行启动决策”的状态。

主要动作：

| 初始化项                  | 实际动作                                       | 设计目的                                                  |
|---------------------------|------------------------------------------------|-----------------------------------------------------------|
| `sec_mmio_init()`         | 初始化关键 MMIO 访问跟踪                       | 为后续关键寄存器值/写次数检查建立软件记录                 |
| Reset Reason              | 读取复位原因，判断是否低功耗唤醒               | 区分冷启动和状态保留的恢复路径                            |
| Pinmux / UART             | 非低功耗唤醒时初始化 Pinmux；配置 UART         | 支持读取 Strap 和输出 ROM 日志                            |
| `static_critical_version` | 设置 Static Critical 数据格式版本              | 让后续启动阶段按确定的数据布局理解静态关键数据            |
| CPUCTRL / Secure Seed     | 从 OTP 配置 CPUCTRL，设置随机种子              | 按芯片配置建立 CPU 运行参数                               |
| Lifecycle                 | 读取 Lifecycle 状态                            | 后续密钥授权、Debug ROM 权限和其他策略都依赖该状态        |
| Debug ROM ePMP            | 按 Lifecycle 配置 Debug ROM 的 PMP 权限        | TEST/DEV/RMA 与 PROD/PROD_END 采用不同 Debug ROM 访问策略 |
| Watchdog / Sensor         | 非低功耗唤醒时重新初始化                       | 恢复启动阶段的监控和传感器配置                            |
| Shutdown                  | `shutdown_init(lc_state)`                      | 载入 OTP 指定的 Shutdown / Alert 策略                     |
| NVM Controller            | `nvm_ctrl_init()`                              | 为后续 Boot Data 和 Manifest 读取准备 NVM                 |
| ePMP Shadow State         | `rom_epmp_state_init(lc_state)`                | 建立与硬件 CSR 对应的软件期望值副本                       |
| AST Check                 | `ast_check(lc_state)`                          | 检查 AST 是否处于预期状态                                 |
| Retention SRAM / Boot Log | 按复位原因和 OTP 初始化保留数据，记录 Boot Log | 为后续启动阶段保留复位和启动信息                          |
| Reset Reason 检查         | 按 OTP 配置二次检查并按需清除                  | 发现复位状态不一致或异常                                  |
| sec_mmio 检查             | 检查关键寄存器值和计数器                       | 在离开初始化阶段前检查关键配置                            |

### 低功耗唤醒是一个特殊路径

如果 Reset Reason 仅表示 `LOW_POWER_EXIT`：

- `rom_init()` 将 `waking_from_low_power` 置为 True；
- 不重新初始化 Pinmux；
- 不重新初始化 Watchdog 和 Sensor Ctrl；
- `rom_state_bootstrap_check()` 不再检查 Bootstrap 请求，而是直接进入 ROM_EXT 正常启动状态。

原因是低功耗唤醒时部分 AON IP 状态仍然保留，不能把它当作一次完整冷启动。

## 4.4 第三阶段：ROM State FSM

状态表位于 `earlgrey_rom.c` 的 `ROM_STATES` 宏，状态遍历实现在 `rom_state.c`。

| 状态                      | 稀疏编码 | Run Callback                | 职责                      |
|---------------------------|---------:|-----------------------------|---------------------------|
| `kRomStateInit`           | `0x5616` | `rom_state_init`            | 调用 `rom_init()`         |
| `kRomStateBootstrapCheck` | `0x0a92` | `rom_state_bootstrap_check` | 判断 Bootstrap 或正常启动 |
| `kRomStateBootstrap`      | `0xd0a0` | `rom_state_bootstrap`       | 进入 Bootstrap            |
| `kRomStateBootRomExt`     | `0xed14` | `rom_state_boot_rom_ext`    | 调用 `rom_try_boot()`     |

状态执行顺序：

```mermaid
flowchart TD
    A["Init"] --> B["BootstrapCheck"]
    B -->|"Bootstrap 请求"| C["Bootstrap"]
    B -->|"无请求 / 低功耗唤醒"| D["BootRomExt"]
    C -->|"协议不返回或触发复位"| E["结束当前 ROM 执行"]
    C -->|"错误返回"| F["Shutdown"]
    D -->|"ROM_EXT 启动成功"| G["跳转离开 ROM"]
    D -->|"启动错误"| F
```

### 为什么使用状态机，而不是把所有函数简单串起来？

**\[源码事实\]**

- `rom_state_fsm_walk()` 根据状态表查找当前状态；
- 每个状态依次执行 pre-run Hook、run callback、post-run Hook；
- 任一 Hook 或状态回调返回错误，错误都会向外传播；
- 状态回调决定下一状态；
- 状态机检查 `current_state != next_state`；
- 状态机使用 CFI 计数器记录状态和回调执行过程；
- `rom_state.h` 中 pre-run/post-run Hook 默认是弱定义空操作，Silicon Creator 可以通过外部 Hook 覆盖。

**\[设计解释\]**

状态机把启动阶段显式化，带来三个实际好处：

1.  Bootstrap 与正常启动有明确分支，不需要把特殊烧录协议塞进镜像验证函数；
2.  每个阶段都有独立 Hook，便于芯片集成方在既定状态边界加入定制逻辑；
3.  状态转换和回调执行可以加入 CFI 检查，比一串不带阶段边界的函数调用更容易检查控制流异常。

**代价：** 状态表、稀疏编码、CFI 计数器和 Hook 增加了代码与验证复杂度；状态表和 Hook 的修改必须同步检查 CFI 期望值。

源码定位：`rom_state.c:10-80`、`rom_state.h:20-38`、`rom_state.h:88-165`、`earlgrey_rom.c:984-1079`。

------------------------------------------------------------------------

# 5. Policy 分析：Boot ROM 中到底有哪些策略？

## 5.1 首先区分 Policy、Mechanism 和 Enforcement

这三个概念不能混用：

| 概念                    | 含义                                     | Boot ROM 示例                                                       |
|-------------------------|------------------------------------------|---------------------------------------------------------------------|
| Policy（策略）          | 根据条件决定允许什么、选择谁或走哪条路径 | Slot A/B 谁先尝试；是否允许 Bootstrap；哪个密钥可用于当前 Lifecycle |
| Mechanism（机制）       | 提供执行策略所需的技术能力               | Manifest 检查、SHA-256 测量、ECDSA 验签、ePMP 区域配置              |
| Enforcement（强制执行） | 让策略不能仅靠软件约定而被绕过           | CPU 取指时由 ePMP 拒绝无 X 权限的区域；NVM Controller 执行门控      |

例如：

- “只允许签名验证通过的 ROM_EXT 执行”是策略目标；
- `rom_verify()` 是认证机制；
- ePMP 和 NVM Controller 是执行权限强制机制。

## 5.2 OpenTitan Boot ROM 的策略分类

**注意：** 下表是为了理解整个 Boot ROM 而建立的分析分类，不代表源码中存在一个统一的 `boot_policy` 模块来实现所有策略。

| 策略类别           | 要回答的问题                             | 主要输入                                                            | 当前实现位置                                       | 输出/动作                |
|--------------------|------------------------------------------|---------------------------------------------------------------------|----------------------------------------------------|--------------------------|
| ROM 执行入口策略   | ROM 是否允许开始执行？                   | OTP `CREATOR_SW_CFG_ROM_EXEC_EN`                                    | `rom_start.S`                                      | 执行 ROM 或停在 WFI      |
| 启动路径选择策略   | 进入 Bootstrap 还是正常 ROM_EXT 启动？   | GPIO Strap、OTP `ROM_BOOTSTRAP_DIS`、低功耗唤醒状态、ROM State Hook | `bootstrap.c`、`rom_state_bootstrap_check()`       | Bootstrap / BootRomExt   |
| 候选镜像排序策略   | Slot A 和 Slot B 谁先尝试？              | 两个 Manifest 的 Security Version、Major、Minor Version             | `boot_policy_manifests_get()`                      | 首选候选与备用候选       |
| Manifest 准入策略  | 候选 Manifest 是否满足基本启动约束？     | Identifier、长度、Manifest 字段、最低安全版本                       | `boot_policy_manifest_check()`、`manifest_check()` | 接受或拒绝候选           |
| Anti-Rollback 策略 | 是否允许低于最低安全版本的镜像？         | Manifest Security Version、Boot Data 最低安全版本                   | `boot_policy_manifest_check()`、`rom_verify()`     | 接受或返回 Rollback 错误 |
| 签名密钥授权策略   | 当前 Lifecycle 下哪些 OTP 密钥有权签名？ | Key ID、OTP Key State、Key Type、Lifecycle                          | `sigverify_otp_keys.c`                             | 返回授权公钥或拒绝       |
| 镜像真实性验证机制 | 镜像内容是否由授权密钥签署且未被修改？   | Manifest、镜像内容、授权公钥、Usage Constraints                     | `rom_verify()`、`sigverify_*.c`                    | 验证成功或失败           |
| 执行权限策略       | 哪个代码区域可以执行？                   | 验证结果、Manifest Code Region、地址映射配置、NVM 执行标志          | `rom_boot()`、`rom_epmp.c`、NVM Controller         | 开放限定 RX / NVM 执行   |
| 失败恢复策略       | 验证失败或交接失败后怎么办？             | 错误阶段、首选/备用候选、Shutdown 状态                              | `rom_try_boot()`、`rom_main()`                     | 尝试备用候选或 Shutdown  |

这些策略不是随机或彼此独立地执行，而是按启动阶段形成决策链：

```text
ROM 执行入口门控
    -> 启动路径选择（Bootstrap / 正常启动）
        -> 候选镜像排序
            -> Manifest 准入与 Anti-Rollback
                -> OTP 密钥授权 + 镜像签名验证
                    -> 执行权限配置与最终检查
                        -> ROM_EXT 交接
```

失败恢复策略横跨这条链：候选镜像认证失败时可以尝试备用候选；初始化、权限检查或已验证镜像的交接失败则按错误路径进入 Shutdown。这个顺序是对当前源码调用关系的归纳，不代表存在一个单独的策略引擎。

## 5.3 `boot_policy.c` 究竟负责什么？

这是最容易被误解的地方。

`boot_policy.c` 并不是整个 Secure Boot 的总策略引擎。它在当前源码中只提供两个核心函数：

1.  `boot_policy_manifests_get()`：获取 Slot A/B 的 Manifest 指针，并按版本字段排序；
2.  `boot_policy_manifest_check()`：检查 Manifest 标识、长度、结构合法性和最低安全版本。

它不负责：

- 判断是否进入 Bootstrap；
- 从 OTP 选择授权签名密钥；
- 执行 ECDSA/SPX 签名验证；
- 配置 ePMP 执行权限；
- 配置 Key Manager DPE；
- 执行 Shutdown。

这些决策/机制分别位于其他 ROM 函数或依赖库中。

## 5.4 候选镜像排序策略：什么时候选 Slot A，什么时候选 Slot B？

源码：`boot_policy.c:15-42`。

比较顺序是：

1.  Security Version 较大的候选优先；
2.  Security Version 相同，Major Version 较大的优先；
3.  Security Version 和 Major Version 相同，Minor Version 较大的优先；
4.  三个版本字段完全相同，Slot A 优先。

| 比较结果                                  | 首选候选 |
|-------------------------------------------|----------|
| A.security_version \> B.security_version  | A        |
| A.security_version \< B.security_version  | B        |
| Security Version 相同，A.major \> B.major | A        |
| Security Version 相同，B.major \> A.major | B        |
| Security/Major 相同，A.minor \>= B.minor  | A        |
| Security/Major 相同，B.minor \> A.minor   | B        |

### 为什么这样排序？

**\[源码事实\]** 代码明确把 Security Version 放在第一优先级，随后才比较软件 Major/Minor Version；完全相同时固定选择 A。单元测试覆盖了这些比较分支及整数边界情况。

**\[设计解释\]** 这种排序把“安全版本优先”与“软件版本优先”区分开：

- Security Version 用于安全版本门槛，不应被普通软件版本号覆盖；
- Major/Minor 用于 Security Version 相同情况下选择更新的候选；
- 固定 Slot A 作为完全相同时的 tie-break，保证结果确定，不依赖未定义行为。

### 候选排序与候选准入不是一回事

排序只决定“先尝试谁”，不代表该候选已经可以启动。

例如：

``` text
Slot A：Security Version = 8，软件版本 = 1.2
Slot B：Security Version = 7，软件版本 = 9.9
最低安全版本：7

排序结果：A 先，B 后
```

A 会先尝试，因为 Security Version 更高；但它仍然必须通过 Manifest 检查和签名验证。若 A 验证失败，ROM 才会尝试 B。B 即使软件版本号更高，也不能因此越过 Security Version 排序规则。

## 5.5 Manifest 准入与 Anti-Rollback 策略

源码：`boot_policy.c:44-62`。

`boot_policy_manifest_check()` 检查：

1.  `manifest->identifier` 必须等于 `CHIP_ROM_EXT_IDENTIFIER`；
2.  `manifest->length` 必须在 ROM_EXT 允许的最小/最大范围内；
3.  `manifest_check(manifest)` 必须通过；
4.  `manifest->security_version` 必须大于或等于 `boot_data.min_security_version_rom_ext`。

如果 Security Version 小于最低值，返回 `kErrorBootPolicyRollback`。

### Boot Data 是什么？

`boot_data_t` 定义在 `lib/boot_data.h`，包含：

- SHA-256 digest；
- Identifier、Format Version、Counter；
- `min_security_version_rom_ext`；
- `min_security_version_bl0`；
- `primary_bl0_slot`；
- Owner/Ownership 状态和相关数据。

Boot Data 存放在 NVM Info Pages（BootData0/BootData1），由 `boot_data_read()` 读取。实现采用追加式记录管理，读取时寻找有效记录；没有有效记录时，根据 Lifecycle 和 OTP 策略决定是否允许使用默认值。

**重要区别：** 当前 ROM 的 `boot_policy_manifests_get()` 并不使用 `boot_data.primary_bl0_slot` 来决定 ROM_EXT Slot A/B 的顺序。该字段在 `boot_data.h` 中明确描述为 BL0 优先槽位，不能误认为它控制当前 ROM_EXT 候选排序。

### Anti-Rollback 的具体作用

假设设备当前最低允许的 ROM_EXT Security Version 是 7：

- 镜像 Security Version = 8：通过版本门槛；
- 镜像 Security Version = 7：通过版本门槛；
- 镜像 Security Version = 6：拒绝，返回 Rollback 错误。

为什么需要它？

如果只验证签名，攻击者可能重新放入一份“签名仍然合法、但已经存在已知漏洞”的旧固件。签名只能证明镜像由授权密钥签署，不能证明它仍然满足当前最低安全版本要求。

`rom_verify()` 还做了一层故障注入硬化：当 Manifest Security Version 低于最低值时，将 `UINT32_MAX` 作为 Anti-Rollback poisoning word 加入后续镜像测量输入。正常路径中，`boot_policy_manifest_check()` 已经会拒绝该镜像；poisoning word 是针对版本检查被故障注入绕过时的额外保护，不能把它误认为主要的版本比较规则。

### Boot Data 完整性不能被过度解释

`boot_data_check()` 会重算 SHA-256 digest 并与缓存值比较；`rom_pre_boot_check()` 也会再次检查缓存 Boot Data。

这证明 ROM 会检测 Boot Data 内容与其 digest 不一致的情况。但仅凭这段 SHA-256 校验代码，不能推导出“攻击者绝对不能重写 Boot Data 及其 digest”。Boot Data 的写入授权、NVM Info Page 访问权限和更新控制还需要结合 NVM Controller 配置继续验证。

## 5.6 密钥授权策略与签名验证机制的区别

### 密钥授权策略

`sigverify_otp_keys.c` 从 OTP 读取：

- `ROT_CREATOR_AUTH_CODESIGN`：签名公钥数据；
- `ROT_CREATOR_AUTH_STATE`：密钥状态。

之后检查公钥分区的 SHA-256 integrity measurement，并根据 Key ID、Provisioned 状态、Key Type 和 Lifecycle 判断密钥是否可用。

当前代码中的 Lifecycle / Key Type 规则：

| Lifecycle | Test Key | Dev Key | Prod Key |
|-----------|----------|---------|----------|
| TEST      | 允许     | 允许    | 允许     |
| DEV       | 拒绝     | 允许    | 允许     |
| PROD      | 拒绝     | 拒绝    | 允许     |
| PROD_END  | 拒绝     | 拒绝    | 允许     |
| RMA       | 允许     | 允许    | 允许     |

因此，不能只说“ROM 从 OTP 读公钥”。真正的决策是：**Manifest 请求的 Key ID 必须对应一个已 Provisioned 且在当前 Lifecycle 下允许使用的密钥。**

代码还随机选择密钥数组遍历起点、执行固定次数遍历，并在返回前二次检查选中的密钥，以降低时序泄露和故障注入跳过检查的风险。

### 签名验证机制

`rom_verify()` 的主要步骤：

1.  先检查 Manifest 准入和 Security Version；
2.  加载 OTBN Boot Services App；
3.  从 OTP 加载授权密钥；
4.  取得 ECDSA P-256 公钥；
5.  如果 SPX 验证在当前 OTP/Lifecycle 配置下启用，则再取得 SPX 公钥和签名；
6.  计算镜像测量值，测量输入包括 Anti-Rollback poisoning word（需要时）、从硬件配置取得的 Usage Constraints，以及 Manifest/镜像摘要区域；
7.  执行 ECDSA P-256 验证，以及配置启用时的 SPX 验证；两种验证的执行顺序随机交换；
8.  返回 NVM 执行配置值。

当前源码中 ECDSA P-256 是必需验证路径；SPX 是按配置启用的附加验证路径。不能将“支持 SPX”写成“每次启动都必然执行 SPX”。

## 5.7 失败恢复策略：什么时候回退，什么时候直接 Shutdown？

这是理解双槽启动最重要的细节。

`rom_try_boot()` 的实际逻辑：

| 情况                                                                    | ROM 行为                                      |
|-------------------------------------------------------------------------|-----------------------------------------------|
| 首选候选的 Manifest/签名验证失败                                        | 尝试备用候选                                  |
| 首选候选的可选不可变区域验证失败                                        | 不进入首选候选交接，继续尝试备用候选          |
| 备用候选验证失败                                                        | 返回错误，最终进入 Shutdown                   |
| 首选候选验证成功，但 `rom_boot()` 的密钥管理/地址映射/ePMP/最终检查失败 | 错误直接返回并进入 Shutdown，不再尝试备用候选 |
| 备用候选验证成功，但 `rom_boot()` 交接失败                              | 返回错误并进入 Shutdown                       |
| ROM 初始化、状态机 Hook 或 Bootstrap 返回不可恢复错误                   | 返回外层并进入 Shutdown                       |

**因此，双槽回退并不是“任何启动错误都自动尝试另一槽”。** 当前代码只在首选候选的验证阶段失败时继续尝试第二候选；一旦已选中验证通过的镜像并开始 `rom_boot()`，交接失败就进入错误收敛路径。

------------------------------------------------------------------------

# 6. 关键架构决策分析

## 6.1 AD-BOOT-01：为什么第一阶段使用不可修改的 Mask ROM？

### 设计问题

如果负责验证固件的 Bootloader 本身存放在可改写 NVM 中，攻击者就可能先替换 Bootloader，再让被替换的验证程序接受恶意固件。这样签名验证本身失去了信任起点。

### 设计要求

- 第一阶段代码必须不能被普通软件替换；
- 必须在芯片复位后直接执行；
- 必须能读取后续启动镜像并验证它；
- 后续软件需要具备更新能力，不能把所有软件都固化在 Mask ROM。

### 候选方案比较

| 方案                               | 工作方式                                          | 优点                   | 缺点                                          |
|------------------------------------|---------------------------------------------------|------------------------|-----------------------------------------------|
| 第一阶段 Bootloader 放在可改写 NVM | Reset 后直接执行 NVM Bootloader                   | 易更新、修改方便       | Bootloader 本身可能被替换，难以建立最初信任   |
| Mask ROM 作为第一阶段              | Reset 后执行不可修改 ROM，再验证 NVM 中的下一阶段 | 提供稳定的硬件信任起点 | ROM 出厂后不能修补，必须谨慎控制 ROM 功能范围 |
| 完全把全部固件固化在 ROM           | 所有功能都放在不可修改代码中                      | 固化代码难以被替换     | 无法灵活升级和修复产品功能                    |

### 当前选择与代价

OpenTitan 选择 Mask ROM 作为第一阶段，ROM_EXT 作为可验证的后续阶段。

代价是：Mask ROM 本身一旦存在设计缺陷，无法通过普通固件更新修复。因此 ROM 应保持职责明确、代码范围受控，并把需要演进的功能放在后续阶段。

**源码事实：** `rom/README.md` 明确说明 ROM 在晶圆制造时写入且不能修改；ROM 的职责是准备并验证 ROM_EXT。

## 6.2 AD-BOOT-02：为什么使用独立的 Bootstrap 分支？

### 设计问题

芯片首次出厂时，NVM 可能没有有效 ROM_EXT；开发、故障恢复或失效分析时，也可能需要重新写入 NVM。若只有正常 Secure Boot 路径，芯片没有可执行的 ROM_EXT 时就缺少固件编程入口。

### 设计要求

- 不依赖现有 ROM_EXT；
- 使用 Mask ROM 中不可修改的代码提供烧录入口；
- 必须有物理进入条件；
- 可以通过 OTP 禁用；
- 烧录的数据仍然必须在后续正常启动时接受 Secure Boot 验证。

### 当前实现

`bootstrap_requested()`：

1.  读取 OTP `OWNER_SW_CFG_ROM_BOOTSTRAP_DIS`；
2.  如果 OTP 表示禁用，直接返回 False；
3.  读取 GPIO Strap，并与 `SW_STRAP_BOOTSTRAP` 比较；
4.  只有允许且 Strap 匹配时才返回 True。

`rom_state_bootstrap_check()` 决定进入 Bootstrap State 还是正常 BootRomExt State。这里还有一个集成扩展点：如果 Bootstrap State 的 pre-run Hook 已经设置 `bootstrap_request`，状态回调就不会再次从 Strap/OTP 计算它；否则才调用 `bootstrap_requested()`。因此实际启动策略输入除了 GPIO Strap 和 OTP，还包括 Silicon Creator 可以覆盖的 ROM State Hook。

`rom_state_bootstrap()` 会输出提示、禁用 Watchdog，并调用 `bootstrap()`。ROM 目录中的 `bootstrap.c` 是入口判断和包装；真正的 SPI Bootstrap 协议由 `lib/bootstrap` 实现。

### Bootstrap 的安全边界

`rom/doc/bootstrap.md` 明确说明：

- 进入 Bootstrap 不要求认证；
- Bootstrap 不验证写入数据的内容；
- 必须通过正确的 Strap 配置才能进入；
- 物理攻击者可以通过擦除后中止协议造成 DoS；
- 但写入的数据仍由后续 Mask ROM Secure Boot 验证，不会仅因为被写入就自动获得执行权限。

因此 Bootstrap 解决的是“如何写入/恢复固件”，不是“如何证明固件可信”。

### 方案比较

| 方案                    | 优点                                     | 缺点                                                     |
|-------------------------|------------------------------------------|----------------------------------------------------------|
| 只依赖 JTAG/调试器烧录  | 生产调试流程可能简单                     | 量产生命周期关闭 Debug 后，恢复和烧录入口可能不可用      |
| 仅支持外部 NVM 编程     | 不需要芯片内部协议                       | 对内部 NVM 或封装后的芯片未必适用                        |
| Mask ROM 内置 Bootstrap | 不依赖现有 ROM_EXT，可用于初始编程和恢复 | 增加 SPI/GPIO/NVM 软件路径；物理进入者可能造成擦除型 DoS |

**当前选择：** ROM 提供 Strap + OTP 控制的 Bootstrap 入口。它把“烧录权限”和“执行权限”分开：Bootstrap 可以写入，Secure Boot 决定能否执行。

## 6.3 AD-BOOT-03：为什么用两个启动槽，并按版本排序？

### 设计问题

单一 ROM_EXT 镜像损坏、升级中断或签名验证失败时，设备可能无法启动。双槽可以保留另一个候选镜像，但需要明确选择规则。

### 候选方案

| 方案                                 | 规则                                                    | 优点                                       | 局限                                 |
|--------------------------------------|---------------------------------------------------------|--------------------------------------------|--------------------------------------|
| 单槽                                 | 只尝试一个镜像                                          | 逻辑简单、存储需求小                       | 镜像损坏后没有备用候选               |
| 固定主槽 + 固定备用槽                | 永远先尝试指定主槽                                      | 简单、可预测                               | 主槽可能比备用槽更旧，排序不体现版本 |
| 按 Security/Major/Minor Version 排序 | 优先更高 Security Version，再比较软件版本，完全相同选 A | 优先尝试安全版本更高的候选，同时保留备用槽 | 排序本身不证明镜像可信，仍需完整验证 |

### 当前选择

OpenTitan 当前 `boot_policy_manifests_get()` 采用第三种方案。

它只产生候选顺序，不代表已经完成认证。每个候选都必须通过 Manifest 准入、Anti-Rollback 和签名验证。

### 实际收益

例如 Slot A 是安全版本 7，Slot B 是安全版本 8：

- ROM 先尝试 B；
- B 签名验证失败时，ROM 再尝试 A；
- A 仍需满足 Boot Data 的最低安全版本；
- 如果 A 低于最低安全版本，也不能因为它是备用槽就获得豁免。

所以备用槽不是 Anti-Rollback 的绕过通道。

## 6.4 AD-BOOT-04：为什么必须使用 ePMP？普通 PMP 为什么不够？

这是 Boot ROM 的关键安全架构决策。

### A. 设计问题：只做软件签名检查还不够

假设 NVM 中有一个 ROM_EXT 候选镜像：

``` text
NVM
+-------------------------------+
| Manifest                      |
|                               |
| ROM_EXT TEXT                  |
|   正常固件代码                |
|                               |
| 未使用区域 / 其他数据         |
+-------------------------------+
```

ROM 计划先读取 Manifest 和镜像，完成签名验证，然后跳转到 ROM_EXT。

但是，CPU 在验证之前仍然可能因为以下原因发生错误取指：

- 软件控制流错误；
- 指针或入口地址计算错误；
- 故障注入使条件判断或跳转路径发生变化；
- 未验证的 NVM 区域被意外当作代码执行。

如果系统只依赖“软件承诺先验签再跳转”，并没有硬件机制强制执行这个顺序。

因此需要 CPU 在取指时也检查权限：未验证的 NVM 代码区不能执行。

### B. 设计目标与约束

OpenTitan 的 `rom/doc/memory_protection.md` 明确给出目标：通过 Ibex ePMP，在 Secure Boot 期间降低未验证代码被执行的风险。

ROM 需要覆盖四类内存映射区域：

- ROM；
- RAM；
- NVM（文档中的早期版本称 eFlash）；
- MMIO。

ROM 设计只需要两个主要的可执行代码区域：

1.  Mask ROM 自身的 ROM TEXT；
2.  签名验证成功之后的 ROM_EXT TEXT。

其余 ROM 数据、NVM 数据、RAM 和 MMIO 不应因为地址可读/可写，就同时获得执行权限。

### C. 为什么普通 PMP 不够？

普通 PMP 的关键语义：

| PMP 配置         | 对 S/U-mode             | 对 M-mode                                       |
|------------------|-------------------------|-------------------------------------------------|
| `L=0` 且匹配区域 | 按 R/W/X 权限检查       | M-mode 不受该未锁定规则限制                     |
| `L=1` 且匹配区域 | 按 R/W/X 权限检查       | M-mode 也受到该规则约束，但规则通常锁定到 Reset |
| 没有匹配项       | 由特权级和 PMP 规则决定 | 普通 PMP 下 M-mode 默认允许                     |

Boot ROM 和 ROM_EXT 都需要在 M-mode 执行。于是产生两个要求：

1.  PMP 规则必须能约束 M-mode；
2.  ROM 必须能在验证完成后修改 ROM_EXT 的执行权限。

普通 PMP 的矛盾：

- 如果 `L=0`，M-mode 可以绕过规则，无法用它强制限制 Boot ROM 自己的执行访问；
- 如果 `L=1`，M-mode 会受规则约束，但规则锁定后无法在启动过程中重新配置，直到 Reset。

这与“启动初期禁止 ROM_EXT 执行，验签后再开放指定区域”的需求冲突。

### D. ePMP 增加的关键能力

OpenTitan 的 ROM 内存保护设计使用两个关键 MSECCFG 模式：

| 能力 | 全称                          | 解决的问题                                                                      |
|------|-------------------------------|---------------------------------------------------------------------------------|
| MMWP | Machine Mode Whitelist Policy | M-mode 访问没有匹配任何 PMP Entry 的地址时，默认拒绝，而不是默认放行            |
| RLB  | Rule Locking Bypass           | 允许软件重新使用/修改带 `L=1` 的 PMP Entry，否则这些规则通常要到 Reset 才能修改 |

当前 ROM 的期望配置为：

``` text
mseccfg:
    MML  = 0
    MMWP = 1
    RLB  = 1
```

`epmp_defs.h` 定义了这几个位；`rom_epmp_state_init()` 在软件期望状态中设置：

``` c
epmp_state.mseccfg = EPMP_MSECCFG_MMWP | EPMP_MSECCFG_RLB;
```

**重要区别：**

- `L=1` 让 PMP 规则对 M-mode 生效；ROM 配置的规则必须带 L，否则不能按预期约束 M-mode；
- `RLB=1` 允许重新配置这些锁定规则；
- `MMWP=1` 让未匹配的 M-mode 访问默认拒绝；
- RLB 不是给内存区域增加 R/W/X 权限，它只影响规则锁定后的可配置性。

这里还有一个跨启动阶段的设计约束：ROM 成功交接后，后续启动阶段甚至操作系统可能需要重新规划和使用全部 PMP Entry。ROM 不能把配置/地址寄存器永久锁死。RLB 让 ROM 可以在当前启动阶段用 `L=1` 规则约束 M-mode，同时保留后续重新利用这些 Entry 的能力。普通 PMP 的永久锁定语义会与这个要求冲突。

### E. 为什么需要动态修改权限？

ROM 的初始配置和验证成功后的配置不同。

| 区域                    | 初始状态                | 验证成功后                                            |
|-------------------------|-------------------------|-------------------------------------------------------|
| ROM TEXT                | RX                      | RX                                                    |
| ROM 其他部分            | R                       | R                                                     |
| NVM                     | R，不允许通过 ePMP 执行 | NVM 中只有 Manifest 指定的 ROM_EXT TEXT 区域可获得 RX |
| ROM_EXT TEXT 专用 Entry | OFF / 不开放执行        | 按验证通过的 Manifest Code Region 配置 RX             |
| ROM_EXT 虚拟地址区      | 未配置                  | 仅在 `address_translation` 启用时，增加只读映射       |
| Main SRAM               | RW，不允许执行          | 保持 RW，不允许执行                                   |
| MMIO                    | RW，不允许执行          | 保持 RW，不允许执行                                   |
| Stack Guard             | No Access               | 保持 No Access                                        |

### F. OpenTitan 实际 Entry 分配

`rom_epmp_init.S` 与 `rom_epmp.c` 实现了以下配置。Entry 编号和权限比“启用 PMP”这个笼统描述更重要。

| Entry | 区域                     | 初始权限/模式                            | 说明                                            |
|------:|--------------------------|------------------------------------------|-------------------------------------------------|
|     0 | TOR 边界地址             | OFF                                      | 地址寄存器作为后续 TOR 下界                     |
|     1 | ROM TEXT                 | RX / TOR / L=1                           | 只允许 ROM 代码执行                             |
|     2 | ROM 其余区域             | R / TOR / L=1                            | ROM 中的非 TEXT 数据只读、不可执行              |
|     3 | ROM_EXT TEXT 下界        | OFF                                      | Entry 4 的 TOR 下界                             |
|     4 | ROM_EXT TEXT             | 初始 OFF；验证后 RX / TOR / L=1          | 只开放 Manifest 指定的执行区域                  |
|     5 | NVM Host Window          | R / NAPOT / L=1                          | NVM 默认只读，不可执行                          |
|     6 | ROM_EXT 虚拟地址区域     | 初始 OFF；地址转换启用时 R / NAPOT / L=1 | 给 ROM_EXT 虚拟地址空间提供只读映射             |
|   7–9 | 保留                     | OFF                                      | 当前 ROM 未使用                                 |
|    10 | MMIO TOR 下界            | OFF                                      | 地址寄存器作为 Entry 11 的 TOR 下界             |
|    11 | MMIO（含 Retention RAM） | RW / TOR / L=1                           | 可读写但不可执行                                |
|    12 | Secondary RAM            | RW / NAPOT / L=1                         | 可读写但不可执行                                |
|    13 | Debug ROM                | 按 Lifecycle 配置                        | TEST/DEV/RMA 为 RWX；PROD/PROD_END 为 No Access |
|    14 | Stack Guard              | No Access / NA4 / L=1                    | 栈底 4 字节禁止访问                             |
|    15 | Main SRAM                | RW / NAPOT / L=1                         | 可读写但不可执行                                |

**Entry 优先级很重要：** ePMP 由编号较低、首先匹配的 Entry 决定访问结果。因此 Entry 4 放在 Entry 5 前面，使较小的 ROM_EXT TEXT 区域可以覆盖 NVM 默认只读规则，形成经过验证后的 RX 例外。

ROM TEXT 与 ROM 其余区域也采用同样的“更具体区域优先”组织方式。

### G. RLB 在 OpenTitan 中不是抽象功能，而是有具体使用场景

1.  汇编阶段先配置 Entry 13 Debug ROM 为带 L 位的权限；
2.  `rom_init()` 读取 Lifecycle 后，调用 `rom_epmp_config_debug_rom()`，将 Entry 13 改成当前 Lifecycle 对应的权限；
3.  验证 ROM_EXT 后，`rom_epmp_unlock_rom_ext_rx()` 配置 Entry 4；
4.  如果 Manifest 开启地址转换，`rom_epmp_unlock_rom_ext_r()` 配置 Entry 6。

其中 Debug ROM Entry 13 的后续 Lifecycle 调整，直接体现了为什么需要在启动过程中重配置已设置 L 位的规则。

### H. 为什么不能只依赖 NVM Controller？

ROM 还调用：

``` c
nvm_ctrl_exec_set(nvm_exec);
```

这与 ePMP 不是同一个控制点：

| 机制                | 控制位置                    | 控制对象                                | 作用                                |
|---------------------|-----------------------------|-----------------------------------------|-------------------------------------|
| ePMP                | Ibex CPU 的物理内存访问检查 | CPU 对 ROM、NVM、RAM、MMIO 等地址的访问 | 决定 CPU 能否读取、写入或取指某地址 |
| NVM Controller EXEC | NVM 控制器                  | NVM 中的执行访问                        | 控制 NVM 是否允许执行代码           |
| 签名验证            | ROM 软件 + 密码学实现       | Manifest 和镜像内容                     | 判断镜像是否被授权                  |

NVM Controller 的执行门控不能替代 CPU 对 ROM 数据、SRAM、MMIO、Stack Guard 等其他区域的访问控制；ePMP 也不能替代 NVM Controller 自身的执行控制。OpenTitan 在交接时同时配置两者。

### I. ePMP 软件状态副本：为什么还要维护一份 RAM Shadow State？

`rom_epmp.h` 明确说明 ePMP 状态分为两部分：

1.  硬件 CSR 中的实际配置；
2.  RAM 中的 `epmp_state_t` 期望配置副本。

每次硬件配置改变，软件副本也必须同步更新。

`epmp_state_check()` 会读取：

- 16 个 `pmpaddr`；
- 4 个 `pmpcfg`；
- `mseccfg`；
- `mseccfgh`；

共 22 项检查，并与软件期望状态比较。

`rom_pre_boot_check()` 在交接前调用该检查。

这样做的目的不是让 RAM 副本提供访问保护；真正的权限检查仍由 ePMP 硬件执行。RAM 副本用于发现硬件 CSR 与 ROM 预期配置不一致的情况。

### J. 替代方案比较

| 方案                           | 能否满足当前需求        | 主要问题/代价                                                         |
|--------------------------------|-------------------------|-----------------------------------------------------------------------|
| 只靠软件验签和跳转约定         | 不足                    | 软件控制流异常或故障注入可能绕过检查，硬件不强制禁止取指              |
| 普通 PMP，所有相关 Entry `L=0` | 不足                    | M-mode 不受未锁定规则约束                                             |
| 普通 PMP，相关 Entry `L=1`     | 部分满足                | M-mode 受约束，但锁定后无法按启动阶段动态修改规则                     |
| ePMP + MMWP + RLB              | 满足 ROM 当前的主要要求 | 需要支持 ePMP 的 Ibex、MSECCFG 配置和更复杂的验证                     |
| 仅使用 NVM Controller EXEC     | 不足以替代              | 不能统一控制 CPU 对 ROM、SRAM、MMIO、Stack Guard 等所有区域的执行权限 |
| 额外增加 SoC 总线防火墙        | 可补充，但不是同一层    | 可以控制其他总线主设备，但增加互连硬件和配置验证成本                  |

### K. 保护边界和代价

- ePMP 是 CPU 侧的访问控制，不自动限制所有 DMA 或其他总线主设备；
- RLB 保留了规则重配置能力，因此必须确保未验证代码无法提前获得 CPU 控制权；
- MMWP 会让未配置区域默认拒绝访问，ROM 必须正确配置所有需要访问的区域；
- 16 个 Entry 有限，TOR/NAPOT 分配需要仔细规划；
- Entry 编号和匹配优先级是安全配置的一部分，不能随意交换；
- ePMP 状态副本必须与硬件 CSR 同步。

### L. 本次源码证据的边界

**\[源码事实\]** `rom_epmp_init.S` 配置 `pmpaddr`/`pmpcfg`；`rom_epmp_state_init()` 将期望 `mseccfg` 设为 MMWP\|RLB；`epmp_state_check()` 读取实际 CSR 并比对。

**\[待验证\]** 本次提供的是 `sw.rar`，不含 Ibex/Top RTL reset 配置。因此 MMWP/RLB 在硬件复位时具体由哪个 RTL reset package 或集成逻辑置位，不能仅凭本次软件源码确认。ROM 的软件期望状态和 `memory_protection.md` 说明了其设计前提，但仍需 RTL 证据闭环。

## 6.5 AD-BOOT-05：为什么验证后还要执行 `rom_pre_boot_check()`？

### 设计问题

签名验证通过，只能说明镜像满足签名认证条件。它不能证明启动期间其他关键配置没有被故障注入、意外写入或状态不一致破坏。

### 当前实现

`rom_pre_boot_check()` 检查：

| 检查项                  | 为什么检查                              |
|-------------------------|-----------------------------------------|
| Alert Handler 配置      | 确保安全告警配置符合预期                |
| Entropy Source 健康配置 | 确保后续依赖随机数的安全模块配置正常    |
| Lifecycle 状态          | 将缓存的 Lifecycle 与硬件重新读取值比较 |
| Boot Data               | 再次检查缓存启动数据的 digest           |
| ePMP                    | 检查实际 CSR 与软件期望配置是否一致     |
| CPUCTRL                 | 检查 CPUCTRL 与 OTP 配置是否一致        |
| RSTMGR Info             | 检查 Reset Manager 信息采集配置         |
| sec_mmio 计数器         | 检查关键 MMIO 写入/检查次数是否符合预期 |

### 架构意义

签名验证是镜像认证；`rom_pre_boot_check()` 是启动环境一致性检查。两者不能互相替代。

如果镜像签名正确，但 ePMP 权限已经被错误修改，ROM 仍不能安全交接。最终检查失败必须阻止跳转。

------------------------------------------------------------------------

# 7. 正常启动路径的详细架构

## 7.1 Boot Data 与候选 Manifest 的来源

当前代码中有两个不同用途的 NVM 区域：

| 对象             | 位置                                  | 用途                         |
|------------------|---------------------------------------|------------------------------|
| Boot Data        | NVM Info Pages：BootData0 / BootData1 | 保存最低安全版本等启动状态   |
| ROM_EXT Slot A/B | NVM Data Host Window 的两个槽         | 存放 ROM_EXT Manifest 和镜像 |

`boot_policy_ptrs.h` 中：

- Slot A Manifest 指针为 `NVM_DATA_BASE_ADDR`；
- Slot B Manifest 指针为 `NVM_DATA_BASE_ADDR + NVM_BYTES_PER_SLOT`。

不要把 Boot Data Info Page 与 ROM_EXT Data Slot 混为一个区域。

## 7.2 正常启动控制图

```mermaid
flowchart TD
    A["rom_try_boot()"] --> B["boot_data_read(lc_state, &boot_data)"]
    B --> C["boot_policy_manifests_get()"]
    C --> D["ordered[0]：首选 Manifest"]
    D --> E["rom_verify()"]
    E --> F["rom_verify_immutable_section()"]
    F --> G{"首选验证是否成功？"}
    G -->|"是"| H["rom_boot(首选)"]
    G -->|"否"| I["ordered[1]：备用 Manifest"]
    I --> J["rom_verify()"]
    J --> K["rom_verify_immutable_section()"]
    K --> L{"备用验证是否成功？"}
    L -->|"是"| M["rom_boot(备用)"]
    L -->|"否"| N["返回错误，进入 Shutdown"]
    H --> O["交接配置失败？"]
    O -->|"是"| N
    O -->|"否"| P["跳转 ROM_EXT"]
    M --> Q["交接配置失败？"]
    Q -->|"是"| N
    Q -->|"否"| P
```

## 7.3 `rom_verify()` 的职责边界

`rom_verify()` 负责协调：

- Anti-Rollback 和 Manifest 约束检查；
- OTBN Boot Services 加载；
- OTP 授权公钥加载和选择；
- Usage Constraints 获取；
- ROM_EXT 测量值计算；
- ECDSA P-256 和配置启用时的 SPX 签名验证；
- 产生后续 NVM 执行控制需要的 `nvm_exec` 值。

它不负责最终打开 ROM_EXT 执行权限。执行权限在后续 `rom_boot()` 中配置。

## 7.4 可选不可变 ROM_EXT Section

`rom_verify_immutable_section()` 根据 OTP `IMMUTABLE_ROM_EXT_EN` 决定是否启用。

如果启用：

1.  从 OTP 读取不可变区域起始偏移和长度；
2.  计算该区域的摘要；
3.  与 OTP 中预置的期望摘要比较；
4.  只有摘要匹配且主 ROM_EXT 验证也成功时，才输出该不可变区域入口地址；
5.  如果 Manifest 启用了地址转换，则将该入口转换到对应虚拟地址。

它是 ROM_EXT 镜像签名验证之外的一项可选附加校验，不应误写为所有设备都无条件执行。

## 7.5 `rom_boot()`：从“已验证镜像”到“允许执行”

`rom_boot()` 是安全交接阶段，主要工作：

1.  更新 Boot Log 中的 ROM_EXT Slot 信息；
2.  根据 OTP 配置选择 Attestation Measurement（OTP Measurement 或 Manifest Binding Value）；
3.  检查 Key Manager DPE 状态；
4.  配置 KDF Engine；
5.  如果 SECRET2 已锁定，则推进 Key Manager DPE、加载 UDS 并派生 Sealing/Attestation 上下文；
6.  按 Manifest 的 `address_translation` 配置地址重映射；
7.  必要时为 ROM_EXT 虚拟地址空间配置只读 ePMP Entry；
8.  为 Manifest 指定的 ROM_EXT TEXT 配置 RX；
9.  执行 `rom_pre_boot_check()`；
10. 调用 `nvm_ctrl_exec_set(nvm_exec)`；
11. 检查关键 MMIO 计数；
12. 可选先跳转到不可变 ROM_EXT Section，再跳转到 ROM_EXT Entry Point。

### Key Manager DPE 的边界

当前源码中，如果 SECRET2 没有锁定，ROM 不执行相应的 Root Key 派生操作，而是让 Key Manager DPE 保持 Reset 状态并交给下一阶段处理。源码还保留了后续完善该情形的 TODO。

因此不能把“rom_boot 必然完成全部 Key Manager 派生”作为无条件结论；它受到 OTP/SECRET2 状态约束。

------------------------------------------------------------------------

# 8. 失败路径与安全关闭

## 8.1 错误如何收敛？

`rom_main()` 的核心结构：

``` c
void rom_main(void) {
  CFI_FUNC_COUNTER_INIT(rom_counters, kCfiRomMain);
  shutdown_finalize(rom_state_fsm_walk(
      rom_states, kRomStateCnt, kRomStateInit, rom_states_cfi));
}
```

状态机返回的错误交给 `shutdown_finalize()`。因此，初始化、状态 Hook、Bootstrap 或正常启动路径中的不可恢复错误最终都进入统一错误处理入口。

## 8.2 失败类型与行为

| 失败点                                                    | 典型行为                 | 是否尝试备用 Slot |
|-----------------------------------------------------------|--------------------------|-------------------|
| ROM_EXEC_EN 未使能                                        | 汇编入口停在 WFI         | 否                |
| ROM 初始化失败                                            | 状态机返回错误，Shutdown | 否                |
| Bootstrap 请求后协议返回错误                              | 状态机返回错误，Shutdown | 不适用            |
| 首选 Manifest 不合法                                      | 尝试备用候选             | 是                |
| 首选 Security Version 低于最低值                          | 尝试备用候选             | 是                |
| 首选签名验证失败                                          | 尝试备用候选             | 是                |
| 首选可选不可变区域校验失败                                | 尝试备用候选             | 是                |
| 备用候选验证失败                                          | 返回错误，Shutdown       | 已无其他候选      |
| 已验证镜像的 Key Manager / 地址映射 / ePMP / 最终检查失败 | 返回错误，Shutdown       | 否                |
| `rom_pre_boot_check()` 发现配置不一致                     | Shutdown                 | 否                |

## 8.3 为什么不能把 Shutdown 理解成普通重试？

回退是针对候选镜像验证失败的策略；Shutdown 是对不可恢复错误的安全响应。

如果 ROM 已经发现关键硬件状态、权限状态或安全检查不一致，继续尝试另一个镜像并不一定能修复这些系统状态。此时应停止交接，而不是把所有错误都当成“当前 Slot 不好，换一个 Slot 再试”。

Shutdown 的实际硬件关闭动作由 `lib/shutdown` 实现；本文只描述 Boot ROM 对该库的初始化和调用关系，不展开 Shutdown IP/库内部实现。

------------------------------------------------------------------------

# 9. Boot ROM 模块与源码映射

## 9.1 ROM 目录内的核心文件

| 文件                             | 架构职责                              | 关键符号/内容                                                                          |
|----------------------------------|---------------------------------------|----------------------------------------------------------------------------------------|
| `rom_start.S`                    | CPU 复位入口、早期初始化、C Runtime   | `_rom_start_boot`、`rom_epmp_init`、`rom_main`                                         |
| `rom_epmp_init.S`                | 初始 PMP 地址和配置寄存器设置         | `pmpaddr*`、`pmpcfg*`                                                                  |
| `rom_epmp.c/.h`                  | ROM 专用 ePMP 状态与运行期区域开放    | `rom_epmp_state_init()`、`rom_epmp_unlock_rom_ext_rx()`、`rom_epmp_config_debug_rom()` |
| `earlgrey_rom.c`                 | ROM 主流程和安全启动控制              | `rom_main()`、`rom_init()`、`rom_verify()`、`rom_boot()`、`rom_try_boot()`             |
| `rom_state.c/.h`                 | 状态机实现、Hook、CFI                 | `rom_state_fsm_walk()`                                                                 |
| `boot_policy.c/.h`               | ROM_EXT 候选排序和 Manifest 准入      | `boot_policy_manifests_get()`、`boot_policy_manifest_check()`                          |
| `boot_policy_ptrs.c/.h`          | Slot A/B Manifest 地址定位            | `boot_policy_manifest_a_get()`、`boot_policy_manifest_b_get()`                         |
| `bootstrap.c/.h`                 | Bootstrap 请求判断和 ROM 入口包装     | `bootstrap_requested()`、`bootstrap()`                                                 |
| `sigverify_otp_keys.c/.h`        | OTP 签名密钥读取、完整性和授权筛选    | `sigverify_otp_keys_init()`、`sigverify_otp_keys_get()`                                |
| `sigverify_keys_ecdsa_p256.c/.h` | ECDSA P-256 Key ID 到 OTP Key 的选择  | `sigverify_ecdsa_p256_key_get()`                                                       |
| `sigverify_keys_spx.c/.h`        | SPX Key ID 到 OTP Key 的选择          | `sigverify_spx_key_get()`                                                              |
| `rom_isrs.c/.h`                  | ROM 异常/中断处理入口                 | NVM Exception、ROM Interrupt、NMI Handler                                              |
| `rom.ld`                         | ROM、RAM、栈和特殊 Section 的链接布局 | `_text_start`、`_text_end`、Stack Guard、`.fips_kat`                                   |
| `BUILD`                          | ROM 构建目标和依赖关系                | `mask_rom_lib`、`earlgrey_rom_lib`、`earlgrey_rom`                                     |

## 9.2 ROM 目录外但由 Boot ROM 调用的软件依赖

| 依赖目录/目标            | 作用                                             |
|--------------------------|--------------------------------------------------|
| `lib/boot_data`          | Boot Data 读取、检查和写入接口                   |
| `lib/manifest`           | Manifest 数据结构和合法性检查                    |
| `lib/sigverify`          | ECDSA/SPX 等签名验证实现                         |
| `lib/epmp_state`         | ePMP CSR 软件期望状态和检查                      |
| `lib/nvm_ctrl`           | NVM Host Window、Info Page、执行控制             |
| `lib/drivers/otp`        | OTP 读取                                         |
| `lib/drivers/lifecycle`  | Lifecycle 状态读取                               |
| `lib/drivers/keymgr_dpe` | Key Manager DPE 操作                             |
| `lib/otbn_boot_services` | OTBN Boot Services 加载                          |
| `lib/shutdown`           | Shutdown 初始化与错误关闭                        |
| `lib/base/sec_mmio`      | 关键 MMIO 值和写次数跟踪                         |
| `lib/cfi`                | CFI 计数器和控制流检查                           |
| `lib/bootstrap`          | SPI Bootstrap 协议实现                           |
| `lib/drivers/*`          | AST、UART、Watchdog、Pinmux、NVM、Entropy 等驱动 |

## 9.3 构建关系

`rom/BUILD` 中：

- `mask_rom_lib` 编译 `rom_start.S`；
- `earlgrey_rom_lib` 编译 `earlgrey_rom.c`，并依赖 Boot Policy、Bootstrap、ROM ePMP、ROM State、OTP Key Selection 等；
- `rom_epmp` 包含 `rom_epmp.c` 和 `rom_epmp_init.S`；
- `rom_state` 包含 `rom_state.c`；
- 最终 `earlgrey_rom` 组合 `mask_rom_lib`、`earlgrey_rom_lib` 和 `rom_isrs`，并使用 ROM linker script。

这说明 Boot ROM 不是一个单独的 C 文件，而是由入口汇编、主流程、状态机、内存保护和公共库共同组成的最终 Mask ROM 镜像。

------------------------------------------------------------------------

# 10. 验证证据：哪些测试支撑这些架构结论？

| 验证对象       | 测试位置                                         | 测试覆盖方向                                                                                               |
|----------------|--------------------------------------------------|------------------------------------------------------------------------------------------------------------|
| Boot Policy    | `rom/boot_policy_unittest.cc`                    | Manifest Identifier、长度、Manifest 合法性、Rollback、Security/Major/Minor Version 排序和 Slot A tie-break |
| ePMP 配置      | `rom/rom_epmp_test.c`                            | ROM `.rodata`、SRAM、NVM、MMIO 等区域不可执行；指定 ROM_EXT 区域开放执行，区域外仍被阻止                   |
| Bootstrap 入口 | `rom/bootstrap_unittest.cc`                      | OTP 禁用和 GPIO Strap 组合下的进入判断                                                                     |
| Bootstrap 协议 | `rom/bootstrap_fuzz_test.cc`、Bootstrap 单元测试 | 协议输入与状态处理                                                                                         |
| ROM 启动流程   | `rom/e2e/` 与 `rom/data/rom_e2e_testplan.hjson`  | ROM 初始化、启动、错误、回退、Bootstrap 和 Shutdown 相关端到端场景                                         |

### 验证结论的边界

这些测试能证明相应的软件路径和配置行为被测试覆盖，但不能仅凭测试文件名推导出完整的故障注入抵抗能力、所有 RTL 角落行为或整个 SoC 的安全性。

对 ePMP 的最终硬件语义，仍应结合 Ibex/ePMP 规范和实际 RTL 验证。

------------------------------------------------------------------------

# 11. 源码与设计文档差异、待验证事项

这一节必须保留。架构分析不能把过时设计文档和当前源码实现混为一谈。

## 11.1 `rom_overview_specification.md` 与当前实现存在差异

当前 `rom/doc/rom_overview_specification.md` 是高层 Mask ROM 文档，但其中部分描述与本次源码快照不一致：

| 项目                     | Overview 文档描述                                                                  | 当前源码实现                                                                                                                      | 处理方式                                                   |
|--------------------------|------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------|
| Silicon Creator 公钥算法 | 文档列出 RSA-3072                                                                  | 当前 `rom_verify()` 使用 ECDSA P-256，且可按配置启用 SPX                                                                          | 以当前代码作为本次实现行为依据；文档需要维护者确认是否过时 |
| Boot Policy              | 文档描述从 Flash Info Page 和 Retention RAM 读取策略，决定主/备用 Slot、临时覆盖等 | 当前 `boot_policy_manifests_get()` 直接比较 Slot A/B Manifest 的 Security/Major/Minor Version；`boot_data` 提供最低安全版本等数据 | 不把旧文档的主/备用侧策略直接套到当前代码                  |
| PMP Entry                | 文档中的简化描述没有完整反映当前所有 Entry                                         | 当前 `rom_epmp_init.S` 还配置 Secondary RAM 和 Debug ROM，`rom_epmp.c` 根据 Lifecycle 调整 Debug ROM                              | 以当前代码的寄存器配置为准，并记录文档差异                 |

## 11.2 `memory_protection.md` 是 Draft，且 Entry 表与当前代码不完全一致

该文档明确标注 Draft。它给出了重要设计目标和 MMWP/RLB 设计理由，但当前代码中还有：

- Entry 12：Secondary RAM；
- Entry 13：Debug ROM，按 Lifecycle 调整权限；
- Entry 4：ROM_EXT TEXT 初始关闭，验证后动态配置；
- Entry 6：在地址转换启用时给 ROM_EXT 虚拟地址空间只读权限。

因此，本文把 `memory_protection.md` 用作设计目标和机制理由的依据，把 `rom_epmp_init.S`、`rom_epmp.c` 和 `epmp_state` 作为当前软件配置事实的依据。

## 11.3 MSECCFG 的硬件复位配置来源尚未从本次软件包确认

当前 ROM 软件：

- 在 `rom_epmp_state_init()` 中将软件期望状态设置为 `MMWP | RLB`；
- 在 `epmp_state_check()` 中读取真实 `mseccfg` 并比较；
- `rom_epmp_init.S` 主要写入 PMPADDR/PMPCFG；
- 本次 `sw.rar` 没有提供对应的 Ibex/Top RTL reset 实现。

因此，硬件在 CPU 进入 ROM 前如何置位 MMWP/RLB，需要后续查看 RTL reset 配置和 ePMP 集成代码。

## 11.4 其他待验证事项

| 问题                             | 为什么需要继续验证                                                     | 下一步证据                                                       |
|----------------------------------|------------------------------------------------------------------------|------------------------------------------------------------------|
| Boot Data 最低安全版本的更新授权 | SHA-256 digest 检查本身不能证明攻击者无法重写数据和 digest             | NVM Info Page 权限、Boot Data 更新调用者、Owner/Creator 权限策略 |
| NVM EXEC 的具体粒度              | ROM 调用 `nvm_ctrl_exec_set(nvm_exec)`，但具体后端可能是 Flash 或 RRAM | 对应 Top 的 NVM Controller 实现和寄存器规范                      |
| ePMP MSECCFG 的复位来源          | ROM 代码没有在 `rom_epmp_init.S` 显式写 MSECCFG                        | Ibex/Top RTL reset package                                       |
| Debug ROM 早期权限窗口           | 汇编初始 Entry 13 为 RWX，`rom_init()` 后按 Lifecycle 调整             | 结合复位状态、Debug ROM 可达性和 RTL 访问路径检查                |
| DMA/其他总线主设备访问控制       | ePMP 约束 CPU 访问，不自动覆盖其他 Master                              | SoC interconnect、防火墙和各 Master 的访问控制                   |
| Bootstrap 烧录后的 NVM 权限      | Bootstrap 写入 NVM，不等于写入后即可执行                               | NVM Controller 权限配置和复位后执行门控测试                      |

------------------------------------------------------------------------

# 12. 架构结论：OpenTitan Boot ROM 的核心设计思想

从芯片设计者角度看，OpenTitan Boot ROM 不是简单的“读取镜像、计算 Hash、跳转”程序，而是一套有明确决策边界的启动控制系统。

## 12.1 核心设计决策汇总

| 决策                  | 解决的问题                                          | 当前方案                                  | 代价/限制                          |
|-----------------------|-----------------------------------------------------|-------------------------------------------|------------------------------------|
| 不可修改 Mask ROM     | 第一阶段验证代码本身必须可信                        | 晶圆制造时固化 Mask ROM                   | ROM 出厂后不能修补                 |
| 汇编先期初始化        | C Runtime 和主 SRAM 使用前需要硬件状态与访问保护    | `rom_start.S` + `rom_epmp_init.S`         | 早期代码顺序严格、调试复杂         |
| ROM State FSM         | 启动分支、Hook 和 CFI 需要明确阶段边界              | 四状态 FSM + pre/post hooks               | 状态表和 CFI 维护成本              |
| Bootstrap 独立分支    | 初始烧录和恢复不能依赖现有 ROM_EXT                  | GPIO Strap + OTP + SPI Bootstrap          | 物理进入者可能造成擦除型 DoS       |
| 双槽候选排序          | 镜像损坏时需要备用候选，并明确版本优先级            | Security Version → Major → Minor → Slot A | 排序不能替代签名验证               |
| Anti-Rollback         | 防止合法签名的旧漏洞固件重新启动                    | Boot Data 最低 Security Version           | 依赖最低版本状态的保护和更新权限   |
| OTP Key Authorization | 防止未授权密钥签署镜像                              | OTP Key ID/State + Lifecycle 规则         | OTP Provisioning 必须正确          |
| ePMP + MMWP/RLB       | M-mode 自身也必须受到权限约束，且启动期间需要重配置 | M-mode 白名单 + 锁定规则可重用            | 增加配置和验证复杂度               |
| NVM EXEC + ePMP       | NVM 控制器和 CPU 地址权限都必须进入允许状态         | 验签后配置 NVM EXEC 和 ROM_EXT RX         | 两个控制层都必须正确配置           |
| 最终一致性检查        | 防止验证后、跳转前关键状态被破坏                    | `rom_pre_boot_check()`、sec_mmio、CFI     | 增加启动代码和执行时间             |
| 统一 Shutdown         | 不可恢复错误不能继续交接                            | `shutdown_finalize()`                     | 可能牺牲可用性，避免不可信继续执行 |

## 12.2 Boot ROM 主线

``` text
不可修改的 Mask ROM
    |
    v
早期硬件初始化
    |
    v
ePMP 建立默认拒绝和区域权限
    |
    v
ROM State FSM
    |
    +----> Bootstrap（烧录/恢复）
    |
    +----> 正常 ROM_EXT 启动
                |
                v
           Boot Data
                |
                v
           Slot A/B 排序
                |
                v
           Manifest 准入
                |
                v
           Anti-Rollback
                |
                v
           OTP 密钥授权
                |
                v
           镜像签名验证
                |
                v
           可选不可变区域验证
                |
                v
           Keymgr / 地址映射
                |
                v
           ePMP 开放限定 RX
                |
                v
           最终安全检查
                |
                v
           NVM EXEC 开放
                |
                v
           跳转 ROM_EXT
```

## 12.3 对后续自研芯片设计的可复用启示

1.  **先定义信任起点，再设计验签流程。** 如果第一阶段验证程序本身可被替换，后续签名验证没有意义。
2.  **签名验证和执行权限是两种不同机制。** 软件认证成功后，还要由硬件强制执行权限边界。
3.  **Policy 必须拆分。** 启动入口、候选排序、Anti-Rollback、密钥授权、执行权限和失败恢复不能混为一个 Boot Policy。
4.  **双槽回退必须定义失败边界。** 哪些错误允许尝试备用镜像，哪些错误必须立即 Shutdown，要在架构阶段明确。
5.  **CPU 保护不等于 SoC 全局保护。** 如果 DMA 或其他 Master 能访问同一存储区域，还要有独立的访问控制。
6.  **安全配置必须可检查。** 软件期望状态和硬件实际寄存器应有明确的校验路径。
7.  **恢复入口必须与执行信任分离。** 可以允许物理接口写入镜像，但不能因为写入成功就自动允许执行。

------------------------------------------------------------------------

# 13. 后续源码专题分析顺序

后续仍然只研究 Boot ROM，建议按照实际执行顺序逐专题深入：

| 顺序 | 专题                             | 重点问题                                                               |
|-----:|----------------------------------|------------------------------------------------------------------------|
|    1 | `rom_start.S` 复位入口           | CPU Reset 后最早执行什么，哪些寄存器/外设先初始化，为什么这样排序      |
|    2 | `rom_epmp_init.S` / `rom_epmp.c` | 每个 PMP Entry 的区域、权限、匹配优先级、MMWP/RLB、硬件与 Shadow State |
|    3 | `rom_state.c`                    | FSM、CFI、Hook 如何工作，为什么要把启动拆成状态                        |
|    4 | `rom_init()`                     | 每个初始化动作解决什么问题，哪些受 Lifecycle/OTP/Reset Reason 控制     |
|    5 | Bootstrap                        | Strap、OTP、SPI 协议、写入边界、DoS 风险和后续验签关系                 |
|    6 | Boot Data                        | 两个 Info Page 的日志、完整性检查、最低安全版本来源和更新权限          |
|    7 | Boot Policy                      | Slot A/B 的候选排序、Manifest 准入、Anti-Rollback 和回退条件           |
|    8 | OTP Key Authorization            | Key ID、Key State、Key Type、Lifecycle 的完整授权矩阵                  |
|    9 | `rom_verify()`                   | Manifest、Usage Constraints、镜像测量、ECDSA/SPX 验证调用链            |
|   10 | 不可变 ROM_EXT Section           | OTP 配置、区域摘要和入口选择                                           |
|   11 | `rom_boot()`                     | Key Manager DPE、地址转换、ePMP、NVM EXEC 和最终跳转                   |
|   12 | Shutdown                         | 各错误类别如何处理，哪些模块被关闭，如何保证失败不继续执行             |

每个专题都必须遵循：

**设计问题 → 需求与约束 → 候选方案 → 当前架构决策 → 工作机制 → 源码映射 → 验证证据 → 能力边界与待验证事项。**

------------------------------------------------------------------------

# 14. 参考源码与设计文档

## 14.1 Boot ROM 目录

- `sw/device/silicon_creator/rom/README.md`
- `sw/device/silicon_creator/rom/BUILD`
- `sw/device/silicon_creator/rom/rom_start.S`
- `sw/device/silicon_creator/rom/rom_epmp_init.S`
- `sw/device/silicon_creator/rom/rom_epmp.c`
- `sw/device/silicon_creator/rom/rom_epmp.h`
- `sw/device/silicon_creator/rom/earlgrey_rom.c`
- `sw/device/silicon_creator/rom/rom_state.c`
- `sw/device/silicon_creator/rom/rom_state.h`
- `sw/device/silicon_creator/rom/boot_policy.c`
- `sw/device/silicon_creator/rom/boot_policy.h`
- `sw/device/silicon_creator/rom/boot_policy_ptrs.c`
- `sw/device/silicon_creator/rom/boot_policy_ptrs.h`
- `sw/device/silicon_creator/rom/bootstrap.c`
- `sw/device/silicon_creator/rom/bootstrap.h`
- `sw/device/silicon_creator/rom/sigverify_otp_keys.c`
- `sw/device/silicon_creator/rom/sigverify_keys_ecdsa_p256.c`
- `sw/device/silicon_creator/rom/sigverify_keys_spx.c`
- `sw/device/silicon_creator/rom/rom_isrs.c`
- `sw/device/silicon_creator/rom/rom.ld`

## 14.2 直接依赖的公共库

- `sw/device/silicon_creator/lib/boot_data.h`
- `sw/device/silicon_creator/lib/boot_data.c`
- `sw/device/silicon_creator/lib/epmp_defs.h`
- `sw/device/silicon_creator/lib/epmp_state.h`
- `sw/device/silicon_creator/lib/epmp_state.c`
- `sw/device/silicon_creator/lib/drivers/epmp.h`
- `sw/device/silicon_creator/lib/drivers/epmp.c`
- `sw/device/silicon_creator/lib/nvm_ctrl.h`
- `sw/device/silicon_creator/lib/nvm_ctrl.c`
- `sw/device/silicon_creator/lib/sigverify/`

## 14.3 ROM 随附设计文档

- `sw/device/silicon_creator/rom/doc/rom_overview_specification.md`
- `sw/device/silicon_creator/rom/doc/memory_protection.md`
- `sw/device/silicon_creator/rom/doc/bootstrap.md`
- `sw/device/silicon_creator/rom/doc/sigverify.md`
- `sw/device/silicon_creator/rom/doc/root_keys.md`
- `sw/device/silicon_creator/rom/doc/shutdown.md`

**注意：** 随附设计文档中部分内容与当前源码快照存在差异。后续分析必须以明确的源码版本为基础，设计文档作为设计意图和约束的补充证据；出现不一致时应保留差异，不得静默合并。
