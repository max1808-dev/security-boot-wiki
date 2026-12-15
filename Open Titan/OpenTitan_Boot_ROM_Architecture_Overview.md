# OpenTitan Boot ROM 整体架构

> **研究范围：仅限 OpenTitan Boot ROM（Mask ROM）自身。**
>
> 本文以用户提供的 `sw.rar` 源码快照（具体 commit / 版本标识：`[待补充]`）为依据。该快照中的构建目标为 Earl Grey `earlgrey_rom`。本文建立 Boot ROM 的整体软件架构和启动控制流程，不展开 ROM_EXT、Owner Firmware、后续启动阶段，也不深入分析密码算法或硬件 IP 的内部实现。

## Change History

| 版本      | 日期       | 变更                                                                                                 |
|-----------|------------|------------------------------------------------------------------------------------------------------|
| draft 0.1 | 2026-12-14 | 建立 Boot ROM 的整体软件架构图、启动流程图、源码模块边界和后续分析范围。                             |
| draft 0.2 | 2026-12-14 | 补充 Change History 日期与源码快照标识占位；明确 §6.2 外部依赖仓库前缀；在 §7/§8 补充 Hardening（防故障注入）分析维度；清理多余分隔线与列表缩进。 |

## 1. 研究目标与边界

Boot ROM 是芯片复位后执行的第一阶段固化软件。它负责完成早期启动准备，选择启动路径，并在正常启动路径中验证 ROM_EXT，配置必要的安全执行环境，最后将控制权交给验证通过的 ROM_EXT。

本 Wiki 只回答三个总体问题：

1. Boot ROM 自身由哪些软件模块组成？
2. 这些模块在启动过程中如何协作？
3. 哪些功能属于 Boot ROM，哪些只是它调用的外部库或硬件？

### 1.1 本文范围

**纳入分析：**

- 汇编复位入口和 C Runtime 建立；
- ePMP 初始配置及运行期权限管理；
- ROM 主入口和 ROM State FSM；
- ROM 初始化；
- Bootstrap 分支的入口判断；
- 正常启动路径中的 Boot Policy、镜像验证和 ROM_EXT 交接；
- Boot ROM 的错误收敛与 Shutdown 调用；
- 与上述模块直接相关的源码组织和构建关系。

**不纳入分析：**

- ROM_EXT 的内部实现；
- Owner Firmware、后续启动阶段和操作系统；
- OTP、Flash、Key Manager、OTBN、HMAC/KMAC 等硬件 IP 的内部 RTL；
- 公共驱动和密码学库的内部算法实现；
- 完整 Bootstrap 协议的内部实现。

### 1.2 三类对象必须区分

| 类别                    | 含义                                                 | 例子                                                         |
|-------------------------|------------------------------------------------------|--------------------------------------------------------------|
| Boot ROM 自身代码       | 编译进 Mask ROM 的启动软件                           | `rom_start.S`、`earlgrey_rom.c`、`rom_state.c`               |
| Boot ROM 调用的软件依赖 | Boot ROM 调用，但实现位于 ROM 目录之外的公共库或驱动 | `boot_data_read()`、Manifest 库、签名验证库、Shutdown 库     |
| Boot ROM 使用的硬件     | Boot ROM 通过寄存器或驱动访问的硬件资源              | OTP、Flash/NVM、SRAM、ePMP、Lifecycle、Key Manager DPE、OTBN |

后续分析某个功能时，应继续沿调用关系区分“ROM 中的策略代码”和“库/驱动中的实现”，不能仅因为 ROM 调用了某个函数，就把整个库都归类为 ROM 目录内的代码。

## 2. Boot ROM 整体软件架构图

下图展示 Boot ROM 内部的软件模块，以及它与外部软件依赖、硬件资源之间的边界。

```mermaid
flowchart TB
    subgraph ROM["Boot ROM：Mask ROM 软件边界"]
        direction TB

        subgraph ENTRY["1. 复位入口与运行环境"]
            VEC["rom_start.S<br/>复位向量 / 早期启动"]
            EPMP0["rom_epmp_init.S + rom_epmp.c<br/>ePMP 初始化与权限管理"]
            CRT["C Runtime 建立<br/>清零 .bss / 设置 SP / Shadow Stack / mtvec"]
            VEC --> EPMP0 --> CRT
        end

        MAIN["2. 主入口<br/>earlgrey_rom.c : rom_main()"]
        FSM["3. 启动控制状态机<br/>rom_state.c / rom_state.h<br/>状态定义位于 earlgrey_rom.c"]
        INIT["ROM 初始化<br/>rom_init()"]
        BSCHECK["Bootstrap 判断<br/>rom_state_bootstrap_check()"]

        BOOTSTRAP["Bootstrap 分支<br/>bootstrap.c"]

        subgraph NORMAL["正常启动 ROM_EXT 分支"]
            TRY["rom_try_boot()"]
            DATA["读取 Boot Data<br/>boot_data_read()"]
            POLICY["Boot Policy<br/>boot_policy.c / boot_policy_ptrs.c<br/>候选 Manifest 排序"]
            VERIFY["镜像验证<br/>rom_verify()"]
            IMM["可选不可变 ROM_EXT 区域验证<br/>rom_verify_immutable_section()"]
            HANDOFF["安全交接<br/>rom_boot()"]
            DATA --> POLICY --> VERIFY --> IMM --> HANDOFF
            TRY --> DATA
        end

        EPMP["ePMP 运行期权限管理<br/>rom_epmp.c"]
        KEYS["OTP 公钥选择与密钥状态处理<br/>sigverify_otp_keys.c<br/>sigverify_keys_ecdsa_p256.c<br/>sigverify_keys_spx.c"]
        ISR["异常 / 中断处理<br/>rom_isrs.c"]
        LINK["ROM 链接布局<br/>rom.ld"]

        SHUTDOWN["错误收敛<br/>shutdown_finalize() 调用"]

        CRT --> MAIN --> FSM --> INIT --> BSCHECK
        BSCHECK -->|"请求 Bootstrap"| BOOTSTRAP
        BSCHECK -->|"正常启动"| TRY
        VERIFY -. "使用密钥选择模块" .-> KEYS
        HANDOFF --> EPMP
        INIT --> EPMP
        FSM -->|"状态执行返回错误"| SHUTDOWN
        BOOTSTRAP -->|"Bootstrap 返回错误"| SHUTDOWN
        TRY -->|"启动流程返回错误"| SHUTDOWN
    end

    subgraph DEPS["ROM 调用的软件依赖（实现位于 ROM 目录之外）"]
        direction TB
        LIB1["Boot Data / Manifest"]
        LIB2["Signature Verification Library"]
        LIB3["Key Manager / OTBN / HMAC / KMAC Drivers"]
        LIB4["Shutdown / sec_mmio / CFI / 通用驱动"]
        LIB5["Bootstrap Library"]
    end

    subgraph HW["硬件资源（不是 ROM 软件模块）"]
        direction TB
        HW1["OTP / Lifecycle"]
        HW2["Flash / NVM Controller"]
        HW3["SRAM / Retention SRAM"]
        HW4["Ibex / ePMP"]
        HW5["Key Manager DPE / OTBN"]
        HW6["Entropy / CSRNG / EDN"]
        HW7["Watchdog / Reset"]
        HW8["Alert / Pinmux / UART / Sensor"]
    end

    DATA -.-> LIB1
    POLICY -.-> LIB1
    VERIFY -.-> LIB2
    KEYS -.-> HW1
    KEYS -.-> LIB3
    HANDOFF -.-> LIB3
    SHUTDOWN -.-> LIB4
    BOOTSTRAP -.-> LIB5
    EPMP -.-> HW4
    EPMP0 -.-> HW4
    INIT -.-> HW1
    INIT -.-> HW2
    INIT -.-> HW3
    INIT -.-> HW8
    VEC -.-> HW1
    VEC -.-> HW3
    VEC -.-> HW6
    VEC -.-> HW7
    VERIFY -.-> HW2
    VERIFY -.-> HW5
    HANDOFF -.-> HW2
    HANDOFF -.-> HW5
```

### 2.1 图中各层的职责

| 层次               | 主要源码                                          | 主要职责                                                                     |
|--------------------|---------------------------------------------------|------------------------------------------------------------------------------|
| 复位入口与运行环境 | `rom_start.S`、`rom_epmp_init.S`                  | 从 CPU 复位入口开始执行，完成必要的早期初始化、初始内存保护和 C Runtime 建立 |
| 主入口与启动控制   | `earlgrey_rom.c`、`rom_state.c`、`rom_state.h`    | 建立 ROM 主流程，按状态机组织启动步骤，并在错误时收敛到 Shutdown             |
| ROM 初始化         | `earlgrey_rom.c : rom_init()`                     | 初始化 ROM 后续启动所需的软件状态和硬件配置                                  |
| Bootstrap 分支     | `bootstrap.c`                                     | 判断满足条件时进入 Bootstrap 路径；它不是正常 ROM_EXT 启动路径               |
| Boot Policy        | `boot_policy.c`、`boot_policy_ptrs.c`             | 获取候选 Manifest，并按启动策略决定尝试顺序                                  |
| 镜像验证           | `earlgrey_rom.c : rom_verify()`、`sigverify_*.c`  | 检查 Manifest、选择授权公钥、计算镜像摘要并执行签名验证                      |
| 不可变区域验证     | `earlgrey_rom.c : rom_verify_immutable_section()` | OTP 配置启用时，额外验证不可变 ROM_EXT 区域                                  |
| 安全交接           | `earlgrey_rom.c : rom_boot()`、`rom_epmp.c`       | 建立后续密钥上下文、配置地址映射和执行权限、完成启动前检查并跳转             |
| 异常与链接支持     | `rom_isrs.c`、`rom.ld`                            | 提供 ROM 异常/中断入口和 ROM 镜像布局                                        |

> **读图注意：** 图中的 `Boot Data / Manifest`、`Signature Verification Library`、各类 Driver 和 Shutdown Library 是 Boot ROM 调用的软件依赖，不代表这些实现全部位于 `sw/device/silicon_creator/rom/` 目录中。硬件资源框也不属于 Boot ROM 软件模块。

## 3. Boot ROM 实际启动控制流程

Boot ROM 的 C 主流程由 `rom_main()` 启动。它通过 `rom_state_fsm_walk()` 遍历在 `earlgrey_rom.c` 中定义的四个状态。

```mermaid
flowchart TD
    A["CPU Reset"] --> B["rom_start.S<br/>汇编复位入口"]
    B --> C["早期硬件初始化"]
    C --> D["rom_epmp_init()<br/>初始 ePMP"]
    D --> E["C Runtime 初始化"]
    E --> F["rom_main()"]
    F --> G["rom_state_fsm_walk()"]
    G --> H["kRomStateInit<br/>rom_init()"]
    H --> I["kRomStateBootstrapCheck<br/>rom_state_bootstrap_check()"]

    I --> J{"是否请求 Bootstrap？"}
    J -->|"是"| K["kRomStateBootstrap<br/>bootstrap()"]
    J -->|"否 / 低功耗恢复路径"| L["kRomStateBootRomExt<br/>rom_try_boot()"]

    K --> M["Bootstrap 执行路径"]
    M -->|"返回错误"| X["shutdown_finalize()"]

    L --> N["读取 Boot Data"]
    N --> O["获取并排序两个候选 Manifest"]
    O --> P["验证首选候选镜像"]
    P --> Q["验证可选不可变区域"]
    Q --> R{"验证成功？"}
    R -->|"是"| S["rom_boot()"]
    R -->|"否"| T["验证备用候选镜像"]
    T --> U["验证可选不可变区域"]
    U --> V{"验证成功？"}
    V -->|"是"| S
    V -->|"否"| X

    S --> W["启动前安全检查<br/>配置执行权限"]
    W --> Y["跳转到 ROM_EXT 入口"]

    G -->|"状态执行返回错误"| X
```

### 3.1 四个 ROM 状态

状态定义位于 `earlgrey_rom.c` 的 `ROM_STATES` 宏中：

| 状态                      |     编码 | 回调函数                    | 作用                      |
|---------------------------|---------:|-----------------------------|---------------------------|
| `kRomStateInit`           | `0x5616` | `rom_state_init`            | 执行 `rom_init()`         |
| `kRomStateBootstrapCheck` | `0x0a92` | `rom_state_bootstrap_check` | 检查是否进入 Bootstrap    |
| `kRomStateBootstrap`      | `0xd0a0` | `rom_state_bootstrap`       | 执行 Bootstrap 分支       |
| `kRomStateBootRomExt`     | `0xed14` | `rom_state_boot_rom_ext`    | 执行正常 ROM_EXT 启动流程 |

状态机由 `rom_state.c` 实现，状态表和各状态回调由 `earlgrey_rom.c` 提供。每个状态包含 pre-run、run、post-run 回调，状态机还结合 CFI 计数器检查执行过程。

### 3.2 两条启动路径

**路径 A：Bootstrap**

当 Bootstrap 请求成立时，状态机进入 `kRomStateBootstrap`，调用 `bootstrap()`。这条路径用于 Bootstrap，不继续执行正常的 ROM_EXT 镜像选择和启动流程。

**路径 B：正常 ROM_EXT 启动**

没有进入 Bootstrap 时，状态机进入 `kRomStateBootRomExt`，调用 `rom_try_boot()`。正常启动路径的主要工作是读取启动数据、选择候选镜像、验证镜像，并在验证成功后执行安全交接。

从低功耗恢复时，`rom_state_bootstrap_check()` 不会按普通冷启动路径重新判断 Bootstrap 请求，而是直接转向 ROM_EXT 启动状态。

## 4. 正常 ROM_EXT 启动路径的内部结构

正常启动由 `rom_try_boot()` 组织。它不是单独完成所有验证，而是协调 Boot Data、Boot Policy、镜像验证和安全交接。

```mermaid
flowchart TB
    A["rom_try_boot()"] --> B["boot_data_read()<br/>读取 Boot Data"]
    B --> C["boot_policy_manifests_get()<br/>取得两个候选 Manifest 并排序"]
    C --> D["rom_verify(首选 Manifest)"]
    D --> E["rom_verify_immutable_section()"]
    E --> F{"首选候选通过？"}
    F -->|"是"| I["rom_boot(首选候选)"]
    F -->|"否"| G["rom_verify(备用 Manifest)"]
    G --> H["rom_verify_immutable_section()"]
    H --> J{"备用候选通过？"}
    J -->|"是"| K["rom_boot(备用候选)"]
    J -->|"否"| L["返回错误<br/>由 rom_main() 收敛到 Shutdown"]
```

### 4.1 Boot Policy

相关源码：

- `boot_policy.c`
- `boot_policy.h`
- `boot_policy_ptrs.c`
- `boot_policy_ptrs.h`

职责：

1. 获取 Slot A 和 Slot B 对应的 Manifest 指针。
2. 按 Security Version 排序。
3. Security Version 相同时，继续比较 Major Version、Minor Version。
4. 版本字段完全相同时，优先 Slot A。
5. 检查 Manifest Identifier、长度、Manifest 合法性和最低安全版本约束。

Boot Policy 负责决定“先尝试哪个候选镜像”以及检查启动策略约束；它本身不等同于完整的密码学签名验证。

### 4.2 镜像验证

主要入口：

`earlgrey_rom.c : rom_verify()`

它协调 Manifest 检查、OTP 公钥选择、镜像摘要计算和签名验证。具体算法实现由签名验证相关代码和公共库提供。

本阶段的整体目标是：确认候选 ROM_EXT 的 Manifest 和镜像内容满足 Boot ROM 的授权及完整性要求。

### 4.3 安全交接

主要入口：

`earlgrey_rom.c : rom_boot()`

在验证成功后，ROM 才执行交接准备，包括：

- 更新启动记录；
- 根据配置建立 Key Manager DPE 所需的测量和派生上下文；
- 按 Manifest 配置处理地址映射；
- 通过 ePMP 配置 ROM_EXT 代码区域的访问权限；
- 执行启动前安全检查；
- 配置 NVM 执行权限；
- 跳转到 ROM_EXT 入口。

这里的关键边界是：**镜像验证成功是开放执行权限的前提。** `rom_boot()` 是验证之后的安全交接阶段，不应与 `rom_verify()` 混为一个步骤。

## 5. Boot ROM 源码模块索引

以下路径均相对于源码仓库根目录。

| 源码文件                                                    | 架构位置       | 本阶段需要理解的内容                                                                     |
|-------------------------------------------------------------|----------------|------------------------------------------------------------------------------------------|
| `sw/device/silicon_creator/rom/rom_start.S`                 | 复位入口       | CPU 复位向量、早期初始化、C Runtime 建立                                                 |
| `sw/device/silicon_creator/rom/rom_epmp_init.S`             | 初始内存保护   | 最早期 ePMP 配置                                                                         |
| `sw/device/silicon_creator/rom/rom_epmp.c`                  | 运行期内存保护 | ROM_EXT 执行权限配置、Debug ROM 权限配置                                                 |
| `sw/device/silicon_creator/rom/rom_epmp.h`                  | 内存保护接口   | ROM ePMP 接口定义                                                                        |
| `sw/device/silicon_creator/rom/earlgrey_rom.c`              | 主流程         | `rom_main()`、`rom_init()`、`rom_try_boot()`、`rom_verify()`、`rom_boot()`、四个状态回调 |
| `sw/device/silicon_creator/rom/rom_state.c`                 | 状态机实现     | 状态遍历、pre/run/post 回调、CFI 相关检查                                                |
| `sw/device/silicon_creator/rom/rom_state.h`                 | 状态机接口     | 状态和回调数据结构                                                                       |
| `sw/device/silicon_creator/rom/boot_policy.c`               | 启动策略       | 候选 Manifest 排序和策略检查                                                             |
| `sw/device/silicon_creator/rom/boot_policy_ptrs.c`          | 候选镜像定位   | Slot A / Slot B Manifest 指针                                                            |
| `sw/device/silicon_creator/rom/bootstrap.c`                 | Bootstrap 分支 | Bootstrap 请求判断及入口调用                                                             |
| `sw/device/silicon_creator/rom/sigverify_otp_keys.c`        | 授权密钥处理   | OTP 公钥读取、密钥状态处理                                                               |
| `sw/device/silicon_creator/rom/sigverify_keys_ecdsa_p256.c` | ECDSA 密钥接口 | ECDSA P-256 公钥选择接口                                                                 |
| `sw/device/silicon_creator/rom/sigverify_keys_spx.c`        | SPX 密钥接口   | SPX 公钥选择接口                                                                         |
| `sw/device/silicon_creator/rom/rom_isrs.c`                  | 异常与中断     | ROM 异常、中断和 NMI 处理入口                                                            |
| `sw/device/silicon_creator/rom/rom.ld`                      | 链接布局       | ROM 镜像、代码、数据和相关地址布局                                                       |
| `sw/device/silicon_creator/rom/BUILD`                       | 构建组织       | ROM 各软件库和最终 `earlgrey_rom` 镜像的组合关系                                         |

## 6. Boot ROM 与外部依赖的边界

源码中的 `BUILD` 文件展示了最终 ROM 镜像的构建组合。可以从中区分 ROM 目录内的代码和 ROM 依赖的公共库。

### 6.1 ROM 目录内的主要构建目标

| BUILD Target                | 主要内容                        |
|-----------------------------|---------------------------------|
| `mask_rom_lib`              | `rom_start.S` 等早期启动代码    |
| `earlgrey_rom_lib`          | `earlgrey_rom.c` 及主流程依赖   |
| `rom_epmp`                  | `rom_epmp.c`、`rom_epmp_init.S` |
| `rom_state`                 | `rom_state.c`                   |
| `boot_policy`               | `boot_policy.c`                 |
| `bootstrap`                 | `bootstrap.c`                   |
| `sigverify_otp_keys`        | OTP 公钥读取和管理              |
| `sigverify_keys_ecdsa_p256` | ECDSA P-256 密钥接口            |
| `sigverify_keys_spx`        | SPX 密钥接口                    |
| `rom_isrs`                  | ROM 异常和中断处理              |
| `earlgrey_rom`              | 最终 ROM 镜像构建目标           |

### 6.2 由 ROM 调用、但实现位于其他目录的依赖

> 以下依赖路径均相对于 `sw/device/silicon_creator/`（公共底层驱动位于 `sw/device/silicon_creator/lib/drivers/` 或仓库 `lib/` 对应目录，具体以 `BUILD` 文件为准）。

| 依赖                     | ROM 使用目的                 |
|--------------------------|------------------------------|
| `lib/boot_data`          | 读取启动数据                 |
| `lib/manifest`           | 访问和检查 Manifest          |
| `lib/sigverify`          | 提供签名验证实现             |
| `lib/otbn_boot_services` | 加载/使用 OTBN Boot Services |
| `lib/drivers/keymgr_dpe` | 操作 Key Manager DPE         |
| `lib/drivers/otp`        | 读取 OTP 配置和密钥数据      |
| `lib/drivers/nvm_ctrl`   | 访问 NVM / Flash 控制器      |
| `lib/shutdown`           | 处理不可恢复错误和安全关闭   |
| `lib/base/sec_mmio`      | 关键 MMIO 访问跟踪和检查     |
| `lib/cfi`                | 控制流完整性相关支持         |

这些依赖属于 Boot ROM 的软件构建依赖，但不应误认为全部实现于 `rom/` 目录。

## 7. 本阶段结论

从源码组织和执行路径看，OpenTitan Boot ROM 可以归纳为：

1. **入口层**：`rom_start.S` 完成复位后的早期初始化和 C Runtime 建立。
2. **控制层**：`rom_main()` 通过 ROM State FSM 组织启动过程。
3. **初始化层**：`rom_init()` 建立后续启动需要的软件状态和硬件配置。
4. **路径选择层**：状态机决定进入 Bootstrap，还是正常 ROM_EXT 启动。
5. **启动策略层**：Boot Policy 读取并排序候选镜像。
6. **认证层**：验证 Manifest、镜像摘要和签名，并处理可选的不可变区域。
7. **交接层**：配置密钥上下文、地址映射、ePMP 和 NVM 执行权限，然后跳转到 ROM_EXT。
8. **错误处理层**：状态机或启动路径返回错误后，由 `rom_main()` 的外层调用收敛到 Shutdown。

**Boot ROM 的主线可以概括为：**

`Reset Entry → Early Initialization → ROM FSM → Bootstrap Check → Boot Policy → Image Verification → Secure Handoff → ROM_EXT`

其中 Bootstrap 是从状态机分出的独立路径；只有正常启动分支才执行 ROM_EXT 的候选镜像选择、验证和交接。

此外，OpenTitan Boot ROM 在控制流与关键判断上广泛采用**防故障注入（Hardened）编程模式**（如稀疏状态编码、CFI 计数、`sec_mmio` 与双重条件校验等），后续移植与分析时需将其与普通功能逻辑区分对待，避免误删安全加固代码。

## 8. 后续源码分析顺序

后续专题仍然只研究 Boot ROM，建议按实际执行顺序推进：

| 顺序 | 专题                     | 主要入口                          |
|------|--------------------------|-----------------------------------|
| 1    | 复位入口与早期初始化     | `rom_start.S`                     |
| 2    | ePMP 初始配置和权限管理  | `rom_epmp_init.S`、`rom_epmp.c`   |
| 3    | ROM 主流程和状态机       | `rom_main()`、`rom_state.c`       |
| 4    | ROM 初始化               | `rom_init()`                      |
| 5    | Bootstrap 分支           | `bootstrap.c`                     |
| 6    | Boot Data 与 Boot Policy | `rom_try_boot()`、`boot_policy.c` |
| 7    | Manifest 与镜像认证      | `rom_verify()`、`sigverify_*.c`   |
| 8    | 不可变区域验证           | `rom_verify_immutable_section()`  |
| 9    | 安全交接                 | `rom_boot()`                      |
| 10   | 错误处理与 Shutdown      | `shutdown_finalize()` 的调用关系  |

每个专题都应继续沿源码调用链分析，并明确标注：

- **源码事实**：能由具体代码、调用关系或构建规则直接证明（包括关键路径上的 Hardening 防故障注入写法）；
- **结构归纳**：对多个源码模块的职责和关系进行归纳；
- **待验证问题**：当前仅凭 Boot ROM 源码不能确定，需要继续检查被调用的库或硬件规范。

## 9. 源码定位

本篇架构图和模块划分主要依据以下源码：

- `sw/device/silicon_creator/rom/README.md`
- `sw/device/silicon_creator/rom/BUILD`
- `sw/device/silicon_creator/rom/rom_start.S`
- `sw/device/silicon_creator/rom/rom_epmp_init.S`
- `sw/device/silicon_creator/rom/rom_epmp.c`
- `sw/device/silicon_creator/rom/earlgrey_rom.c`
- `sw/device/silicon_creator/rom/rom_state.c`
- `sw/device/silicon_creator/rom/rom_state.h`
- `sw/device/silicon_creator/rom/boot_policy.c`
- `sw/device/silicon_creator/rom/boot_policy.h`
- `sw/device/silicon_creator/rom/bootstrap.c`
- `sw/device/silicon_creator/rom/sigverify_otp_keys.c`
- `sw/device/silicon_creator/rom/sigverify_keys_ecdsa_p256.c`
- `sw/device/silicon_creator/rom/sigverify_keys_spx.c`

本文没有把 ROM_EXT 的源码纳入分析范围。公共库和硬件仅作为 Boot ROM 的依赖边界列出，后续如需分析其内部实现，应单独标注研究范围。
