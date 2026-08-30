# -*- coding: utf-8 -*-
from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path

from docx import Document
from docx.text.paragraph import Paragraph
from docx.oxml import OxmlElement

V12_DESCRIPTION = "面向广泛化妆新手重定产品口径；补齐语音打断、通话/相机步骤续接、同源麦克风权限、默认设备播报、导入响应边界、本次会话统计、手机竖屏方向与 GPU→CPU 恢复不打断教程"
V13_DESCRIPTION = "修复 Safari 相机采集暂停/重启竞态；收紧动态 MiniMax 语音请求契约并补充服务端边界测试"


def set_paragraph_text(paragraph: Paragraph, text: str) -> None:
    """Replace text while retaining the paragraph's existing style/properties."""
    p = paragraph._p
    for child in list(p):
        if child.tag.endswith("}r") or child.tag.endswith("}hyperlink"):
            p.remove(child)
    paragraph.add_run(text)


def append_after(paragraph: Paragraph, text: str) -> Paragraph:
    node = OxmlElement("w:p")
    paragraph._p.addnext(node)
    inserted = Paragraph(node, paragraph._parent)
    inserted.style = paragraph.style
    inserted.add_run(text)
    return inserted


def all_paragraphs(document: Document):
    yield from document.paragraphs
    for table in document.tables:
        for row in table.rows:
            for cell in row.cells:
                yield from cell.paragraphs


def main() -> int:
    if len(sys.argv) != 3:
        raise SystemExit("usage: update-design-doc.py INPUT.docx OUTPUT.docx")
    source = Path(sys.argv[1])
    target = Path(sys.argv[2])
    document = Document(source)

    # Cover and metadata.
    for paragraph in document.paragraphs:
        if paragraph.text == "2026-08-09" and not any(
            other.text == "2026-08-09" for other in document.paragraphs[:3]
        ):
            set_paragraph_text(paragraph, "2026-08-30")
        if "设计基线" in paragraph.text and (
            "v1.0" in paragraph.text or "v1.1" in paragraph.text or "v1.2" in paragraph.text
        ):
            set_paragraph_text(
                paragraph,
                paragraph.text.replace("v1.0", "v1.3")
                .replace("v1.1", "v1.3")
                .replace("v1.2", "v1.3")
                .replace("2026-08-09", "2026-08-30"),
            )

    # Update the metadata and version-record tables by content, not by a
    # fragile table index, so the script remains usable if the TOC changes.
    for table in document.tables:
        original_rows = list(table.rows)
        for row in original_rows:
            cells = row.cells
            row_text = " | ".join(cell.text for cell in cells)
            if "文档版本" in row_text and len(cells) >= 2:
                if cells[1].text.strip() in {"v1.0", "v1.1", "v1.2"}:
                    cells[1].text = "v1.3"
            if "v1.0" in row_text and "完成竞赛版产品" in row_text:
                recorded_versions = {
                    existing.cells[0].text.strip()
                    for existing in table.rows
                    if existing.cells
                }
                if "v1.1" not in recorded_versions:
                    new_row = table.add_row()
                    values = ["v1.1", "2026-08-30", "项目组", "接入五 Tab 产品壳层、电话式助手、六套妆容、可选浏览器单句语音指令；补齐通话/相机降级与移动端回归"]
                    for cell, value in zip(new_row.cells, values):
                        cell.text = value
                if "v1.2" not in recorded_versions:
                    new_row = table.add_row()
                    values = [
                        "v1.2",
                        "2026-08-30",
                        "项目组",
                        V12_DESCRIPTION,
                    ]
                    for cell, value in zip(new_row.cells, values):
                        cell.text = value
                if "v1.3" not in recorded_versions:
                    new_row = table.add_row()
                    values = ["v1.3", "2026-08-30", "项目组", V13_DESCRIPTION]
                    for cell, value in zip(new_row.cells, values):
                        cell.text = value
            if cells and cells[0].text.strip() == "v1.2" and len(cells) >= 4:
                cells[3].text = V12_DESCRIPTION
            if cells and cells[0].text.strip() == "v1.3" and len(cells) >= 4:
                cells[3].text = V13_DESCRIPTION
            if "P0 初赛必须" in row_text and "一套教程" in row_text:
                for cell in cells:
                    if "一套教程" in cell.text:
                        cell.text = cell.text.replace(
                            "隐私授权、相机、预检、一套教程、Face Landmarker、Canvas 目标区、TTS/字幕、大按钮/键盘、Hand Landmarker、张掌下一步、动作与区域提示、无相机降级、性能治理",
                            "五 Tab 产品壳层、六套内置教程、隐私授权、相机、预检、Face Landmarker、Canvas 目标区、TTS/字幕、可选单句语音指令、大按钮/键盘、Hand Landmarker、张掌下一步、动作与区域提示、无相机降级、性能治理",
                        )

        # Earlier iterations of the updater could append v1.1 twice. Keep the
        # first history row for each version and remove only exact duplicates.
        if any(
            row.cells and row.cells[0].text.strip() == "v1.0"
            for row in table.rows
        ):
            seen_versions: set[str] = set()
            for row in list(table.rows):
                if not row.cells:
                    continue
                version = row.cells[0].text.strip()
                if version not in {"v1.0", "v1.1", "v1.2", "v1.3"}:
                    continue
                if version in seen_versions:
                    table._tbl.remove(row._tr)
                else:
                    seen_versions.add(version)

    # Surgical copy updates in the body.
    for paragraph in all_paragraphs(document):
        if paragraph.text == "“无界妆伴”是一款面向银龄化妆新手及轻中度低视力、手部操作不便人群的浏览器端实时化妆指导网页：它不只展示“可以变成什么样”，而是通过大字、字幕、语音、面部定位和可选手势，实时告诉用户“现在做什么、应该做在哪里、何时可以进入下一步”。":
            set_paragraph_text(
                paragraph,
                "“无界妆伴”是一款面向广泛化妆新手、同时照顾银龄、轻中度低视力与手部操作不便需求的浏览器端实时化妆指导网页：它不只展示“可以变成什么样”，而是通过分步卡片、字幕、语音、面部定位和可选手势，实时告诉用户“现在做什么、应该做在哪里、何时可以进入下一步”。",
            )
        elif paragraph.text == "现有美妆工具普遍强调试色、虚拟妆效或生成漂亮结果，但对真正缺乏经验的用户而言，“知道结果”不等于“能够做到”。银龄用户还可能同时面对以下障碍：":
            set_paragraph_text(
                paragraph,
                "现有美妆工具普遍强调试色、虚拟妆效或生成漂亮结果，但对真正缺乏经验的用户而言，“知道结果”不等于“能够做到”。这些障碍在银龄、低视力和手部操作不便用户身上往往更加突出：",
            )
        elif paragraph.text == "语音识别、聊天机器人、登录、支付、订阅、云端历史。":
            set_paragraph_text(
                paragraph,
                "连续后台录音、开放式聊天机器人、登录、支付、订阅、云端历史。P0 仅提供用户主动点击后的单句浏览器语音识别，且不把识别文字上传到本应用服务端。",
            )
        elif paragraph.text == "不启用语音输入，因此不请求麦克风。":
            set_paragraph_text(
                paragraph,
                "默认不启用语音输入；只有用户在通话中主动点击“开始说话”才请求浏览器语音识别能力。",
            )
        elif "固定朗读文字由 `fixed-speech.json` 单一维护" in paragraph.text and "三套 MP3" in paragraph.text:
            set_paragraph_text(
                paragraph,
                "内置教程固定朗读文字由 `fixed-speech.json` 单一维护，并离线预生成受控风格的 MP3。当前提交包只包含并验收“温柔陪伴”六段音频；元气朋友、简洁教练只有在各自完整六段生成并通过哈希复核后才启用，缺失时界面禁用该选项或退回设备语音。运行时只读取静态文件，严禁自动付费补生成。",
            )
        elif paragraph.text == "TTS：开启 / 关闭，默认由用户在此页明确开启。":
            set_paragraph_text(
                paragraph,
                "TTS：开启 / 关闭；字幕与设备本地语音默认开启，但只在用户主动发起通话或教程后播报。MiniMax AI 语音仍需用户单独明确选择。",
            )

    # Broaden the product positioning without removing the accessibility
    # validation group that anchors the competition narrative.
    for table in document.tables:
        row_texts = [" | ".join(cell.text for cell in row.cells) for row in table.rows]
        if any("银龄化妆新手" in text and "60 岁" in text for text in row_texts):
            if not any("广泛化妆新手" in text for text in row_texts):
                new_row = table.add_row()
                new_row.cells[0].text = "广泛化妆新手"
                new_row.cells[1].text = "希望边画边学、需要分步陪伴或想复刻灵感妆容的用户，是产品的主要使用群体"
            for row in table.rows:
                if row.cells and row.cells[0].text.strip() == "银龄化妆新手":
                    row.cells[1].text = "主要指 60 岁及以上、缺少系统化妆经验、仍能通过屏幕或放大界面使用镜面指导的重点包容验证群体"
        for row in table.rows:
            if row.cells and row.cells[0].text.strip() == "扣题性" and len(row.cells) >= 2:
                row.cells[1].text = "服务广泛化妆新手，并以银龄、低视力与操作不便用户作为重点包容验证群体，通过可调字号、语音、字幕、免触控和隐私保护减少美妆体验障碍"

    # Keep the existing heading/TOC stable while adding the implemented ASR
    # boundary immediately under the TTS strategy section.
    if not any("可选语音指令" in paragraph.text for paragraph in document.paragraphs):
        for paragraph in document.paragraphs:
            if paragraph.text == "TTS 不是屏幕阅读器替代品。":
                append_after(
                    paragraph,
                    "可选语音指令（浏览器 ASR）：通话界面提供“开始说话”按钮；每次只识别一条中文指令，识别结束立即停止，不做后台连续录音。优先使用 SpeechRecognition 或 webkitSpeechRecognition；不支持或被拒绝时显示原因，文字输入和快捷按钮保持等价能力。识别结果只进入本地 parseCallIntent，不会发送到本应用服务端，也不会写入 LocalStorage/IndexedDB；浏览器厂商可能按自身隐私政策处理麦克风音频。",
                )
                break

    if not any("GPU→CPU 后台恢复" in paragraph.text for paragraph in document.paragraphs):
        for paragraph in document.paragraphs:
            if paragraph.text.startswith("降级只减少自动能力，不删除字幕"):
                append_after(
                    paragraph,
                    "GPU→CPU 后台恢复不会打断已经通过或主动跳过预检的用户，也不会把正在进行的教程强制拉回预检；首次启动和页面从后台恢复仍需完成一次画面确认。手机镜面方向优先读取视频真实元数据，横竖屏切换后在下一动画帧同步 Canvas 尺寸。",
                )
                break

    if not any("动态语音接口只接受结构化对象" in paragraph.text for paragraph in all_paragraphs(document)):
        for paragraph in all_paragraphs(document):
            if "动态合成采用" in paragraph.text or "MiniMax AI 语音仍需用户单独明确选择" in paragraph.text:
                append_after(
                    paragraph,
                    "动态语音接口只接受结构化对象：教程编号必须是 inspiration-*，版本与步骤编号使用受限字符集，文案必须为字符串；非法请求在进入密钥预算或供应商调用前返回 422。",
                )
                break

    if not any("FramePump 停止时会释放单帧背压" in paragraph.text for paragraph in all_paragraphs(document)):
        for paragraph in all_paragraphs(document):
            if paragraph.text.startswith("GPU→CPU 后台恢复"):
                append_after(
                    paragraph,
                    "FramePump 停止时会释放单帧背压、重置采集节奏和连续失败计数；旧的异步 ImageBitmap 结果带 generation 校验，不能覆盖暂停后新一轮采集。",
                )
                break

    document.core_properties.modified = datetime.now(timezone.utc)
    target.parent.mkdir(parents=True, exist_ok=True)
    document.save(target)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
