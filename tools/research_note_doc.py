"""从本机模板生成待核对的科研说明，不联网且不更改模板。"""
import copy
import datetime
import json
import sys
import struct
import zipfile
from xml.etree import ElementTree as ET

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
ET.register_namespace('w', W[1:-1])

def set_text(element, value):
    texts = element.findall('.//' + W + 't')
    if not texts:
        run = ET.SubElement(element, W + 'r')
        texts = [ET.SubElement(run, W + 't')]
    texts[0].text = value
    texts[0].set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
    for item in texts[1:]:
        item.text = ''

def generate(template, target, payload):
    with zipfile.ZipFile(template) as z:
        content = {item.filename: z.read(item.filename) for item in z.infolist()}
    root = ET.fromstring(content['word/document.xml'])
    date_value = datetime.date.fromisoformat(payload['date'])
    date_text = f'日期：{date_value.year}年{date_value.month}月{date_value.day}日'
    for p in root.findall('.//' + W + 'body/' + W + 'p'):
        text = ''.join(t.text or '' for t in p.findall('.//' + W + 't'))
        if text.startswith('本次采购的服务及费用如下'):
            set_text(p, '本次报账涉及的国外大模型服务及费用如下：')
        elif text.startswith('上述服务用于'):
            set_text(p, payload['draft'])
        elif text.startswith('因【'):
            root.find('.//' + W + 'body').remove(p)
        elif text.startswith('合计：'):
            set_text(p, '国外大模型服务合计：人民币 ' + payload['total'] + ' 元。')
    for p in root.findall('.//' + W + 'body/' + W + 'p'):
        for t in p.findall('.//' + W + 't'):
            if (t.text or '').startswith('日期：'):
                t.text = date_text
    table = root.find('.//' + W + 'body/' + W + 'tbl')
    if table is None:
        raise ValueError('说明模板缺少明细表')
    rows = table.findall(W + 'tr')
    if len(rows) < 2:
        raise ValueError('说明模板缺少明细行')
    header_cells = rows[0].findall(W + 'tc')
    if len(header_cells) == 5:
        set_text(header_cells[4], '报账金额 CNY')
    prototype = copy.deepcopy(rows[1])
    for row in rows[1:]:
        table.remove(row)
    for entry in payload['lines']:
        row = copy.deepcopy(prototype)
        cells = row.findall(W + 'tc')
        if len(cells) != 5:
            raise ValueError('说明模板明细列无效')
        for cell, value in zip(cells, [entry.get('service') or entry['name'], entry.get('period') or '见原单', entry.get('original') or '待核对', entry.get('rate') or '原单未列明', entry['amount']]):
            set_text(cell, value)
        table.append(row)
    signature = payload.get('signature')
    if signature:
        data = open(signature, 'rb').read()
        if len(data) < 24 or data[:8] != b'\x89PNG\r\n\x1a\n':
            raise ValueError('电子签名不是有效的 PNG 图片')
        width, height = struct.unpack('>II', data[16:24])
        if not width or not height:
            raise ValueError('电子签名尺寸无效')
        cx = 1100000
        cy = min(400000, max(1, round(cx * height / width)))
        rel_name = 'word/_rels/document.xml.rels'
        rels = ET.fromstring(content[rel_name])
        rel_ns = '{http://schemas.openxmlformats.org/package/2006/relationships}'
        existing = {r.get('Id') for r in rels}
        index = 1
        while 'rIdResearchSignature' + str(index) in existing:
            index += 1
        rid = 'rIdResearchSignature' + str(index)
        ET.SubElement(rels, rel_ns + 'Relationship', {'Id': rid, 'Type': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image', 'Target': 'media/research-signature.png'})
        ET.register_namespace('', rel_ns[1:-1])
        content[rel_name] = ET.tostring(rels, encoding='utf-8', xml_declaration=True)
        content['word/media/research-signature.png'] = data
        types = ET.fromstring(content['[Content_Types].xml'])
        ct = '{http://schemas.openxmlformats.org/package/2006/content-types}'
        if not any(x.get('Extension', '').lower() == 'png' for x in types):
            ET.SubElement(types, ct + 'Default', {'Extension': 'png', 'ContentType': 'image/png'})
        ET.register_namespace('', ct[1:-1])
        content['[Content_Types].xml'] = ET.tostring(types, encoding='utf-8', xml_declaration=True)
        paragraph = next((p for p in root.findall('.//' + W + 'body/' + W + 'p') if ''.join(t.text or '' for t in p.findall('.//' + W + 't')).startswith('项目负责人签字')), None)
        if paragraph is None:
            raise ValueError('模板缺少项目负责人签字栏')
        for child in list(paragraph):
            if child.tag != W + 'pPr':
                paragraph.remove(child)
        text_run = ET.SubElement(paragraph, W + 'r')
        ET.SubElement(text_run, W + 't').text = '项目负责人签字：'
        drawing = f"""<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:drawing><wp:inline><wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="9001" name="项目负责人签名"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="signature.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"""
        paragraph.append(ET.fromstring(drawing))
        date_run = ET.SubElement(paragraph, W + 'r')
        ET.SubElement(date_run, W + 'br')
        ET.SubElement(date_run, W + 't').text = date_text
    content['word/document.xml'] = ET.tostring(root, encoding='utf-8', xml_declaration=True)
    with zipfile.ZipFile(target, 'x', zipfile.ZIP_DEFLATED) as z:
        for name, data in content.items():
            z.writestr(name, data)

if __name__ == '__main__':
    with open(sys.argv[3], encoding='utf-8') as f:
        generate(sys.argv[1], sys.argv[2], json.load(f))
