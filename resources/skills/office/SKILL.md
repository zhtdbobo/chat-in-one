---
name: office
description: 创建、读取、编辑、校验或转换 Word（docx）、PPT（pptx）、Excel（xlsx）与 PDF 文档，以及处理 .doc/.xls 旧格式、公式重算或格式检查。在 LightPilot 中通过 run_command 执行 Python 或 Office COM 脚本完成。
---

# Office 文档任务（LightPilot 适配版）

本环境通过 `run_command` 在工作区运行脚本处理文档，没有专用的 `document_render` / `document_convert` 工具。生成的文件保存在当前工作区内（如 `output/` 目录），最后把具体文件路径告知用户。

## 0. 先确认可用运行时

在工作区执行只读探测（只读命令通常自动运行）：

```powershell
python -c "import docx, pptx, openpyxl; print('PY_OFFICE_OK')" 2>&1; Get-Command soffice -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source
```

- 优先使用 `python-docx`、`python-pptx`、`openpyxl` 读写现代格式（`.docx` / `.pptx` / `.xlsx`）。
- 若缺 Python 库，先告知用户拟安装的包名（如 `pip install python-docx python-pptx openpyxl pypdf`）并取得同意后再装。
- 旧格式 `.doc` / `.ppt` / `.xls` 不能被 python-docx/python-pptx/openpyxl 直接打开：Windows 装有 Office 时可用 PowerShell COM（`New-Object -ComObject Word.Application` / `Excel.Application`）转成 `.docx`/`.xlsx` 副本；或安装 LibreOffice 后用 `soffice --headless --convert-to docx --outdir <目录> <文件>`。

## 常见坑与正确做法

- **Word（python-docx）**：
  - 改文字尽量在 run 内修改（`for run in paragraph.runs: ...`）；直接 `paragraph.text = ...` 会清掉段落内字体、加粗、颜色等 run 级格式。
  - 中文字体除了 `run.font.name`，还要设置东亚字体：
    ```python
    from docx.oxml.ns import qn
    run.font.name = 'Calibri'
    rPr = run._element.get_or_add_rPr()
    rFonts = rPr.rFonts
    if rFonts is None:
        from docx.oxml import OxmlElement
        rFonts = OxmlElement('w:rFonts'); rPr.append(rFonts)
    rFonts.set(qn('w:eastAsia'), '微软雅黑')
    ```
  - 读取表格用 `doc.tables` 的 `row.cells`，注意合并单元格会重复引用同一文本。
- **PowerPoint（python-pptx）**：
  - python-pptx **无法测量文字是否溢出文本框**。字体调大或加字后，尽量转成 PDF/图片检查（用 PowerPoint COM `Presentation.SaveAs(pdfPath, 32)` 或 `soffice --headless --convert-to pdf`），或者把页数、每页文本框字数和保存路径报告给用户请其确认版式，不要声称自己已「亲眼看到」排版正常（当前 `read_file` 只能读文本）。
  - 替换占位符文字保留原 run 字体样式；新建形状时显式设置 `word_wrap = True` 和字号。
- **Excel（openpyxl）**：
  - openpyxl 写公式只写入公式字符串、**不计算结果**，Excel/WPS 打开后才重算；若后续脚本要用 `data_only=True` 读值，必须先用 Excel COM 或 LibreOffice 打开重算另存一次。
  - 不要用 `pandas.read_excel` + `to_excel` 直接覆盖已有工作簿——会丢失其它 sheet、公式与格式；用 `load_workbook(path)` 修改目标 sheet 再 `wb.save()`。
  - 样式合并单元格只在左上角单元格有值。
- **PDF**：
  - 提取文本优先 `pypdf`（`pip install pypdf`）或 `pdftotext`（若系统已装）；加密或扫描版 PDF（无文本层）要如实说明是扫描件，不能靠文字提取。
  - 需要重算 Excel 公式时可用 Excel COM（`$wb.RefreshAll(); $wb.CalculateFullRebuild()` 后 `Save()`），脚本结束后务必 `Quit()` 并释放 COM 对象，避免残留后台 EXCEL 进程。

## 安全与交付习惯

- 默认**保留原文件**，结果另存为新文件名（如 `report_v2.docx`）或先备份；只有用户明确要求覆盖时才替换。
- 不在脚本里硬编码工作区外绝对路径，所有文件使用工作区相对路径；不要读取或写出任何 `.env`、密钥文件内容。
- 交付时报告：生成/修改了哪些文件（工作区相对路径）、用了什么方法、哪些地方未能自动校验（如版式渲染、公式缓存值）。
