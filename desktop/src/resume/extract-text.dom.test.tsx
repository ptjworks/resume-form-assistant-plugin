import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { extractText } from "./extract-text.ts";
import { DocxLimitError } from "./docx-extract.ts";

// docx 分支用 DOMParser 把 mammoth 出的 HTML 转成纯文字（见 extract-text.ts 的 textFromHtml）。
// node --test 没有全局 DOMParser，这条用例挪到这里用 jsdom 跑；其余纯逻辑用例留在 extract-text.test.ts。
//
// jsdom 的 Blob/File 没有实现 arrayBuffer()（真实浏览器与 Tauri webview 都有），
// 只在这个测试文件里用 FileReader 垫一个，不改生产代码。
if (typeof File.prototype.arrayBuffer !== "function") {
  File.prototype.arrayBuffer = function (this: File) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
}

describe("extractText docx（jsdom）", () => {
  it("docx 走注入的抽取器，HTML 转成纯文字并归一混入的部首码位", async () => {
    const deps = {
      docxToHtml: async () => "<p>⻢⻓⻘（⽤⼾研究）</p>\n<p>某大学</p>",
      pdfToText: async () => {
        throw new Error("not used");
      },
    };
    const file = new File(["x"], "r.docx");
    await expect(extractText(file, deps)).resolves.toBe("马长青（用户研究）\n某大学");
  });

  // mammoth 出的真实 HTML 块级标签之间没有换行（"<p>张三</p><p>某大学</p>"），
  // textContent 会把它们粘成一整行「张三某大学」。这里的 HTML 故意不带换行，
  // 用来锁死 extract-text.ts 在拿 textContent 前先按块级收尾标签补换行的修复。
  it("mammoth 输出没有换行也能按段落、单元格分行", async () => {
    const deps = {
      docxToHtml: async () =>
        "<p>张三</p><p>某大学</p><table><tr><td>a</td><td>b</td></tr></table>",
      pdfToText: async () => {
        throw new Error("not used");
      },
    };
    const file = new File(["x"], "r.docx");
    const text = await extractText(file, deps);
    expect(text.split("\n").filter(Boolean)).toEqual(["张三", "某大学", "a", "b"]);
  });

  // mammoth 走动态 import：打包产物缺文件或者应用更新到一半时，这一步会失败——
  // 不是这份 .docx 本身有问题，说「确认它能正常打开」只会让用户去修一份没坏的文件。
  it("docx 组件加载失败时说重启应用，不是文件本身的问题", async () => {
    const deps = {
      docxToHtml: async () => {
        throw new Error("Failed to fetch dynamically imported module");
      },
      pdfToText: async () => {
        throw new Error("not used");
      },
    };
    const file = new File(["x"], "r.docx");
    await expect(extractText(file, deps)).rejects.toThrow("Word 解析组件加载失败，请重启应用后重试。");
  });

  it("docx 解压超限时透传超限提示而不是报成文件损坏", async () => {
    const deps = {
      docxToHtml: async () => {
        throw new DocxLimitError("Word 文件内部内容解压后超过大小上限，无法读取。");
      },
      pdfToText: async () => {
        throw new Error("not used");
      },
    };
    const file = new File(["x"], "bomb.docx");
    await expect(extractText(file, deps)).rejects.toThrow("超过大小上限");
  });

  it("端到端真实 DOCX：补页眉、补纯 DrawingML 文本框、不重复带 VML 备用文本框、去 showingPlcHdr 占位", async () => {
    const ns = [
      'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
      'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
      'xmlns:v="urn:schemas-microsoft-com:vml"',
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
      'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
    ].join(" ");
    const draw = (t: string) =>
      `<w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing>`;
    const withFallback = `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${draw("荣誉一等奖")}</mc:Choice>`
      + "<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>荣誉一等奖</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>";
    const drawingOnly = `<w:r>${draw("技能：TypeScript")}</w:r>`;
    const placeholder = "<w:sdt><w:sdtPr><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>单击或点击此处输入文字。</w:t></w:r></w:sdtContent></w:sdt>";
    const filledSdt = "<w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>汉族</w:t></w:r></w:sdtContent></w:sdt>";

    const zip = new JSZip();
    zip.file(
      "[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    zip.file(
      "_rels/.rels",
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    );
    zip.file(
      "word/_rels/document.xml.rels",
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
        + '<Relationship Id="rIdF1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>',
    );
    zip.file("word/header1.xml", `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${ns}><w:p><w:r><w:t>周明 13800009999</w:t></w:r></w:p></w:hdr>`);
    zip.file("word/footer1.xml", `<?xml version="1.0" encoding="UTF-8"?><w:ftr ${ns}><w:p><w:r><w:t>第 1 页</w:t></w:r></w:p></w:ftr>`);
    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?><w:document ${ns}><w:body>`
        + `<w:p><w:r><w:t>正文段落</w:t></w:r>${withFallback}${drawingOnly}</w:p>`
        + `<w:p>${placeholder}</w:p>`
        + `<w:p>${filledSdt}</w:p>`
        + '<w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:footerReference w:type="default" r:id="rIdF1"/></w:sectPr>'
        + "</w:body></w:document>",
    );

    const bytes = await zip.generateAsync({ type: "arraybuffer" });
    const text = await extractText(new File([bytes], "resume.docx"));
    expect(text).toContain("周明 13800009999");
    expect(text).not.toContain("第 1 页");
    expect(text).toContain("技能：TypeScript");
    expect(text).toContain("汉族");
    expect(text).not.toContain("单击或点击此处输入文字");
    expect(text.match(/荣誉一等奖/g)).toHaveLength(1);
  });

  it("端到端 DOCX：忽略未引用页眉，v:oval 备用文本框不丢失内容", async () => {
    const ns = [
      'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
      'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
      'xmlns:v="urn:schemas-microsoft-com:vml"',
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
      'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
    ].join(" ");
    const draw = (t: string) =>
      `<w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing>`;
    const ovalFallback = `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${draw("项目亮点A")}</mc:Choice>`
      + "<mc:Fallback><w:pict><v:oval><v:textbox><w:txbxContent><w:p><w:r><w:t>项目亮点A</w:t></w:r></w:p></w:txbxContent></v:textbox></v:oval></w:pict></mc:Fallback></mc:AlternateContent></w:r>";

    const zip = new JSZip();
    zip.file(
      "[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    zip.file(
      "_rels/.rels",
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    );
    zip.file(
      "word/_rels/document.xml.rels",
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>',
    );
    zip.file("word/header1.xml", `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${ns}><w:p><w:r><w:t>旧联系方式</w:t></w:r></w:p></w:hdr>`);
    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?><w:document ${ns}><w:body>`
        + `<w:p><w:r><w:t>新简历</w:t></w:r>${ovalFallback}</w:p><w:sectPr/></w:body></w:document>`,
    );

    const bytes = await zip.generateAsync({ type: "arraybuffer" });
    const text = await extractText(new File([bytes], "clean.docx"));
    expect(text).toContain("新简历");
    expect(text).toContain("项目亮点A");
    expect(text).not.toContain("旧联系方式");
  });

  it("端到端 DOCX：UTF-16LE 编码的 document.xml 经 BOM 解码后 mammoth 正常提取正文", async () => {
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const xml = `<?xml version="1.0" encoding="UTF-16"?><w:document ${ns}><w:body><w:p><w:r><w:t>林小雅 后端开发工程师</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`;
    const utf16le = new Uint8Array(2 + xml.length * 2);
    utf16le[0] = 0xff;
    utf16le[1] = 0xfe;
    for (let i = 0; i < xml.length; i += 1) {
      const code = xml.charCodeAt(i);
      utf16le[2 + i * 2] = code & 0xff;
      utf16le[2 + i * 2 + 1] = code >>> 8;
    }

    const zip = new JSZip();
    zip.file(
      "[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    zip.file(
      "_rels/.rels",
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    );
    zip.file("word/document.xml", utf16le);

    const bytes = await zip.generateAsync({ type: "arraybuffer" });
    const text = await extractText(new File([bytes], "utf16.docx"));
    expect(text).toContain("林小雅 后端开发工程师");
  });

  it("注入类实例 docx 提取器时保留原型方法与 this 绑定", async () => {
    class CustomDocxExtractor {
      private tag: string;
      constructor(tag: string) {
        this.tag = tag;
      }
      async docxToHtml() {
        return `<p>${this.tag}</p>`;
      }
    }
    const instance = new CustomDocxExtractor("来自类实例的简历正文");
    await expect(extractText(new File(["x"], "inst.docx"), instance)).resolves.toBe("来自类实例的简历正文");
    await expect(extractText(new File(["x"], "inst.docx"), { deps: instance })).resolves.toBe("来自类实例的简历正文");
  });

  it("端到端 DOCX：正文含 a:blip r:embed 图片引用、.rels 图片关系与 word/media/image1.png 时文字照常提取不报错", async () => {
    const ns = [
      'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
      'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
    ].join(" ");
    const blipDrawing =
      '<w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="Photo"/>'
      + '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
      + '<pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr>'
      + '<pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill>'
      + "<pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>";
    // 1x1 透明 PNG
    const tinyPng = Uint8Array.from(
      atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="),
      (c) => c.charCodeAt(0),
    );

    const zip = new JSZip();
    zip.file(
      "[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Default Extension="png" ContentType="image/png"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    zip.file(
      "_rels/.rels",
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    );
    zip.file(
      "word/_rels/document.xml.rels",
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>',
    );
    zip.file("word/media/image1.png", tinyPng);
    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?><w:document ${ns}><w:body>`
        + `<w:p><w:r><w:t>林小雅 头像上方正文</w:t></w:r></w:p>`
        + `<w:p><w:r>${blipDrawing}</w:r></w:p>`
        + `<w:p><w:r><w:t>教育背景：复旦大学</w:t></w:r></w:p>`
        + "<w:sectPr/></w:body></w:document>",
    );

    const bytes = await zip.generateAsync({ type: "arraybuffer" });
    const text = await extractText(new File([bytes], "with-image.docx"));
    expect(text).toContain("林小雅 头像上方正文");
    expect(text).toContain("教育背景：复旦大学");
  });
});
