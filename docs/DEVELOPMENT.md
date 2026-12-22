# 开发与贡献指南

本文面向希望从源码运行、测试或改进票据簿的贡献者。首次安装和日常使用请参阅[教师使用指南](TEACHER_GUIDE.md)。

## 本地运行

需要 Node.js 24；发布流水线使用 Node.js 24.22.3。

```bash
git clone https://github.com/morningD/Guanzizai-Receipt.git
cd Guanzizai-Receipt
npm ci
npm run dev:local
```

在浏览器打开 `http://127.0.0.1:8030/`。使用校内集成还需要 Python、[学校功能依赖](../tools/requirements-school.txt)以及 Chrome 或 Microsoft Edge。服务默认使用系统 Python，也可通过 `RECEIPT_PYTHON_BIN` 指定安装了依赖的 Python 可执行文件。不要将个人数据目录、凭据或真实票据提交到仓库。

## 验证修改

```bash
npm run check
npm test
npm run build:portable-preview
```

`npm test` 运行公开仓库中的测试；涉及历史真实材料的测试留在授权环境。公开 CI 在 Linux、Windows 和 macOS 上执行类型检查、测试与构建。校内账号权限、不同学院的实际流程及实体打印机需要在具备条件的环境中验证；提交时请说明实际覆盖的范围。

## 票据集名称模板

新建票据集的名称和光标位置由 `src/new-line-title.ts` 按当前本地年月生成；国内差旅为默认类型。灰色的「地名」「会议名」「类型」仅作为界面提示，不写入输入值或保存结果。切换类型时保留用户已经自定义的名称；默认模板可随类型切换。模板不在数字、英文与中文之间强制加入空格，也不改写既有票据集名称。修改模板时可运行 `npx vitest run src/new-line-title.test.ts`，核对年月、插入位置和提示文字。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| `src/` | React 界面、票据模型、分类与配对规则 |
| `server/` | 本机服务、材料与设置接口、更新和诊断 |
| `tools/`、`treasury_research/` | 华师大系统集成和财务状态工具 |
| `templates/` | 国外 AI 科研用途说明空白 Word 模板 |
| `scripts/portable/` | 启动、数据目录和更新相关脚本 |
| `docs/` | 用户指南、版本说明与开发文档 |

## 报告问题和提交修改

可以在 [Issues](https://github.com/morningD/Guanzizai-Receipt/issues) 描述问题或建议。请提供版本、操作系统、复现步骤、预期结果和实际结果；分享截图或日志前，请检查姓名、工号、经费信息、登录凭据和票据内容。应用内「历史日志 → 导出反馈日志」可预览并下载脱敏诊断文件，由用户自行选择是否附上。

欢迎提交 Pull Request，包括错误修复、测试、文档和学院适配。建议为行为变化附上相应测试，并说明未覆盖的真实环境；校内业务以学校及所在学院的实际规定为准。
