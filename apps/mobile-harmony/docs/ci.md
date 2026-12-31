# GitHub Actions 与手机测试

## 自动构建

`Mobile HarmonyOS CI` 在相关代码推送到 `main` 后运行，也支持手动运行。相关 PR 由 `CI` 调用不需要凭据的鸿蒙契约、单元测试和类型检查。原生构建仅在受信任的 `main` 上执行。

单独检查 AppGallery Connect 访问权限时，运行 `gh workflow run mobile-harmony-ci.yml --ref main -f check_agc_access=true`。该模式只读取 AGC 版本元数据，其他构建和发布参数必须保持默认值。

原生构建使用 GitHub 托管的 macOS ARM64 runner、华为官方 command-line-tools `26.0.0.821`、SDK 26。最低运行版本为 `6.1.0(23)`，目标版本为 `26.0.0`；构建脚本会解开 HAP，检查实际清单中的最低 API、目标 API、包名和 Release SDK 标记。下载包的 SHA-256 固定在 workflow 中，不使用非官方 SDK 镜像。

仓库 Secret `HARMONY_TOOLS_URL` 保存官方下载地址（含临时签名参数，不能写入仓库）。下载地址失效时，从官方页面重新获取**同一版本**地址并更新 Secret；升级版本时同时核对并更新 SHA-256。不要上传 SDK 到 Release 或构建产物。

Linux 构建使用同版本的官方 Linux x64 工具包和 JDK 21。把下载地址放到仓库 Secret `HARMONY_LINUX_TOOLS_URL`，把华为公布的 ZIP SHA-256 放到仓库 Variable `HARMONY_LINUX_TOOLS_SHA256`。从 `main` 手动运行工作流，设置 `native_runner=linux`、`release_channel=verify` 和当前的 `expected_version`。这会在 Ubuntu 上验证 Rust 原生库、HAP 元数据、发布 APP 签名和华为 API 访问。验证通过后，把仓库 Variable `HARMONY_NATIVE_RUNNER` 设为 `linux`，日常原生 CI 和发布候选都会使用 Ubuntu。把该变量设为 `macos` 或移除即可切回 macOS。

成功后在 Actions 的 Artifacts 下载 `harmony-api23plus-unsigned-<commit>`，包含：

- Debug / Release 未签名 HAP。
- Release APP 分发容器。
- CodeLinter 报告、提交号、版本号和包 SHA-256。

这些包仅用于构建验证，**不是可以点击下载后直接在手机安装的测试版本**。流水线不代表真机功能验收通过，也不自动公开发布应用。

本地复现原生构建：

```sh
cd apps/mobile-harmony && ohpm install --all
cd ../..
HARMONY_TOOLS_DIR=/absolute/path/to/command-line-tools node apps/mobile-harmony/scripts/build-ci.mjs
```

## 应用身份与待完成门禁

- Bundle Name：`ai.xopc.xopc`
- AGC APP ID：通过 GitHub Environment `harmony-testing` 的 `vars.HUAWEI_AGC_APP_ID` 注入（旧包名 `ai.xopc.mobile` 已废弃）
- 最低 API 23（HarmonyOS 6.1）/ 目标 API 26；低于 API 23 的手机不在支持范围。

旧包名的应用注册及本机 DevEco 调试签名生成已完成；新包名 ai.xopc.xopc 已注册，已生成匹配 Release Profile 并完成本地签名回验。2026-10-24 已为新包名创建包含 3 台测试设备的 Debug Profile，但 CI 中的旧调试证书与该 Profile 不匹配，签名 Secrets 待换成同一密钥对应的证书、密钥库和 Profile。签名配置备份在 Git 忽略的 `signing/build-profile.local.json`（仅本机），材料在用户的 `.ohos/config` 目录。0.1.14 受邀测试版已提交预审；DevEco 登录或生成模拟器配置不等于真机安装已通过。

调试安装需要匹配设备范围的调试 Profile；手机独立下载安装应使用华为测试分发渠道及其要求的签名包、账号和检查流程，不能以 GitHub Release 链接绕过平台签名/安装限制。

## 受限测试签名

手机测试分发走 `Mobile HarmonyOS CI` 的手动运行入口。选择 `main`，填写 `expected_version`（与 `AppScope/app.json5` 里的 `versionName` 一致），再选择 `release_channel`。

- `internal` 提交到现有 `xopc 内测` 群组。测试时间从配置提交时起算，有效期 14 天，华为发布生效后即可测试。
- `external` 提交到 `external_group` 指定的现有外部 AppTest 群组。
- `verify` 构建并验证发布签名，查询华为 API 权限，不创建测试版本。

发布步骤先构建、检查 HAP 和 APP 的版本与签名，再上传、等待华为解析、核对版本与唯一绑定群组、提交并回读审核状态。需要续跑时，从之前运行的摘要复制 `resume_package_id` 和 `resume_version_id`。已进入审核或已审核通过的同一版本会跳过重复提交。流程使用 `harmony-testing` 环境的 `HARMONY_RELEASE_SIGNING_JSON`（发布证书、匹配的发布 Profile、密钥库、别名和密码）与 `HUAWEI_AGC_SERVICE_ACCOUNT_JSON`，签名 APP 只在 runner 的临时目录使用。外部邀请测试仍按华为要求审核。参见 [华为 Testing API 指南](https://developer.huawei.com/consumer/cn/doc/app/agc-help-test-api-guide-0000002236015562/)。

## 真机调试 HAP

在 Actions 手动运行本流程，分支选择 `main`，启用 `sign_test_hap`。签名只接受 `ai.xopc.xopc` 的有效 Debug Profile 和 API 23 Debug HAP，不执行正式上架签名。

GitHub Environment `harmony-testing` 的分支策略仅允许 `main`。以下 Secrets 仅注入手动签名步骤：`HARMONY_TEST_KEY_ALIAS`、`HARMONY_TEST_STORE_PASSWORD`、`HARMONY_TEST_KEY_PASSWORD`、`HARMONY_TEST_KEYSTORE_BASE64`、`HARMONY_TEST_PROFILE_BASE64`、`HARMONY_TEST_CERT_BASE64`、`HARMONY_TEST_ARTIFACT_KEY`。前三个是别名和可移植密码，中间三个是对应文件的 Base64，最后一个是随机 32 字节十六进制加密密钥。不要把 DevEco 本机加密密码直接当作可移植密码；不得上传 `.ohos/config/material` 主密钥目录。

签名后调用官方工具验签。由于 Profile 包含测试设备标识，签名包不会明文上传到公开仓库的 Artifacts。`harmony-api23plus-test-encrypted-<commit>` 仅保存 AES-256-GCM 加密包和不含设备标识的校验摘要，保留 7 天。私钥、密码、证书与 Profile 不提交 Git、不打印到日志。

下载加密产物后，在已保存 `signing/artifact-key` 的本机执行：

```sh
node apps/mobile-harmony/scripts/decrypt-test-hap.mjs /absolute/path/to/xopc-test-signed.hap.enc
```

输出位于 Git 忽略的 `.test/ci/xopc-test-signed.hap`（权限 0600；已有文件时拒绝覆盖）。加密密钥只保存在本机忽略目录与 Environment Secret，不放在下载链接里。调试包仍仅能安装到 Profile 授权的设备；这一产物不是华为测试分发链接。

参考：[Huawei CI 工具](https://developer.huawei.com/consumer/cn/testing/get-started/)、[签名配置](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-signing-auto)、[测试与分发](https://developer.huawei.com/consumer/cn/appgallery/devstart/)。
